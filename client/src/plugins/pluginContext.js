// pluginContext.js - Builds the scoped PluginContext (ctx) passed to plugin.activate(ctx)
// and tracks every registered resource for guaranteed cleanup on deactivate/reload.

import {
  addPluginGeoJSONLayer,
  addPluginPointsLayer,
  addPluginGridLayer,
  addPluginImageOverlay,
  addPluginTileLayer,
  interpolatePointsToGrid,
  makePluginLayerId,
  removePluginLayer,
  setPluginLayerVisibility,
} from "./pluginLayerAdapter.js";
import {
  registerPluginPresetDef,
  unregisterPluginPresetDef,
  upsertPluginPanel,
  removePluginPanel,
} from "./pluginRegistryCore.js";
import { getLayerById, getLayersForWindow } from "../ui/layerControl.js";
import { getActiveWindow, getWindowById } from "../ui/tabWindowManager.js";
import { getGlobalLocale } from "../lib/stores/i18nCore.js";
import { fetchTree, fetchGridData } from "../api/catalogApi.js";

function readStorageJSON(key, fallback) {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeStorageJSON(key, value) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function createPluginContext(record, hostBindings, disposables) {
  const pluginId = record.id;
  const manifest = record.manifest || { id: pluginId, name: pluginId };
  const baseUrl = record.baseUrl || `/plugins/${pluginId}`;
  const dataUrl = record.dataUrl || `/plugins/${pluginId}/data`;
  const storagePrefix = `micaps.plugin.${pluginId}.`;
  const settingsKey = `${storagePrefix}__settings__`;
  const settingsListeners = new Set();

  const track = (fn) => {
    if (typeof fn === "function") {
      disposables.push(fn);
    }
  };

  const resolveWinAndMap = (winId = null) => {
    const win = (winId ? (hostBindings.getWindowById?.(winId) || getWindowById(winId)) : null)
      || hostBindings.getActiveWindow?.()
      || getActiveWindow()
      || null;
    const resolvedId = win?.id || winId || "default";
    const map = hostBindings.getMapInstance?.(resolvedId) || win?.map || null;
    return { win, winId: resolvedId, map };
  };

  const trackedLayerEntries = new Map(); // fullId -> { winId }

  const trackLayer = (fullId, winId) => {
    trackedLayerEntries.set(fullId, { winId });
  };

  track(() => {
    for (const [fullId, info] of trackedLayerEntries.entries()) {
      const { win, map } = resolveWinAndMap(info.winId);
      const layer = getLayerById(fullId, win || info.winId);
      if (layer) {
        removePluginLayer(map, layer, win || info.winId);
      }
    }
    trackedLayerEntries.clear();
  });

  const buildSettings = () => {
    const defaults = {};
    if (manifest.settings && typeof manifest.settings === "object") {
      for (const [k, def] of Object.entries(manifest.settings)) {
        if (def && def.default !== undefined) defaults[k] = def.default;
      }
    }
    const saved = readStorageJSON(settingsKey, {});
    return { ...defaults, ...(saved && typeof saved === "object" ? saved : {}) };
  };

  const ctx = {
    apiVersion: "1.0",
    plugin: {
      id: pluginId,
      manifest,
      baseUrl,
      dataUrl,
    },

    http: {
      async fetch(url, init = {}) {
        return fetch(url, init);
      },

      async proxy(targetUrl, init = {}) {
        const encoded = encodeURIComponent(String(targetUrl || ""));
        const proxyEndpoint = `/api/plugins/${encodeURIComponent(pluginId)}/proxy?url=${encoded}`;
        return fetch(proxyEndpoint, init);
      },

      async proxyJson(targetUrl, init = {}) {
        const resp = await ctx.http.proxy(targetUrl, {
          ...init,
          headers: { Accept: "application/json", ...(init.headers || {}) },
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => resp.statusText);
          throw new Error(`Proxy HTTP ${resp.status}: ${text.slice(0, 200)}`);
        }
        return resp.json();
      },

      async localText(relPath) {
        const clean = String(relPath || "").replace(/^\/+/, "");
        const resp = await fetch(`${dataUrl}/${clean}`);
        if (!resp.ok) {
          throw new Error(`Local file HTTP ${resp.status} for ${clean}`);
        }
        return resp.text();
      },

      async localJson(relPath) {
        const clean = String(relPath || "").replace(/^\/+/, "");
        const resp = await fetch(`${dataUrl}/${clean}`, { headers: { Accept: "application/json" } });
        if (!resp.ok) {
          throw new Error(`Local JSON HTTP ${resp.status} for ${clean}`);
        }
        return resp.json();
      },

      async listLocalFiles() {
        const resp = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/files`);
        if (!resp.ok) {
          const text = await resp.text().catch(() => resp.statusText);
          throw new Error(`List local files HTTP ${resp.status}: ${text.slice(0, 200)}`);
        }
        const json = await resp.json();
        return Array.isArray(json?.files) ? json.files : [];
      },
    },

    layers: {
      interpolatePointsToGrid,

      addGeoJSON(opts = {}) {
        const { win, winId, map } = resolveWinAndMap(opts.winId);
        const fullId = addPluginGeoJSONLayer(map, win, pluginId, opts);
        trackLayer(fullId, winId);
        hostBindings.syncLayers?.(winId);
        hostBindings.syncLegend?.(winId);
        return fullId;
      },

      addPoints(opts = {}) {
        const { win, winId, map } = resolveWinAndMap(opts.winId);
        const fullId = addPluginPointsLayer(map, win, pluginId, opts);
        trackLayer(fullId, winId);
        hostBindings.syncLayers?.(winId);
        hostBindings.syncLegend?.(winId);
        return fullId;
      },

      addGrid(opts = {}) {
        const { win, winId, map } = resolveWinAndMap(opts.winId);
        const fullId = addPluginGridLayer(map, win, pluginId, opts);
        trackLayer(fullId, winId);
        hostBindings.syncLayers?.(winId);
        hostBindings.syncLegend?.(winId);
        return fullId;
      },

      addImageOverlay(opts = {}) {
        const { win, winId, map } = resolveWinAndMap(opts.winId);
        const fullId = addPluginImageOverlay(map, win, pluginId, opts);
        trackLayer(fullId, winId);
        hostBindings.syncLayers?.(winId);
        return fullId;
      },

      addTileLayer(opts = {}) {
        const { win, winId, map } = resolveWinAndMap(opts.winId);
        const fullId = addPluginTileLayer(map, win, pluginId, opts);
        trackLayer(fullId, winId);
        hostBindings.syncLayers?.(winId);
        return fullId;
      },

      setVisibility(layerId, visible, winId = null) {
        const fullId = String(layerId).startsWith(`plugin-${pluginId}-`)
          ? layerId
          : makePluginLayerId(pluginId, layerId);
        const { win, winId: resolvedId, map } = resolveWinAndMap(winId || trackedLayerEntries.get(fullId)?.winId);
        const layer = getLayerById(fullId, win || resolvedId);
        if (layer) {
          layer.visible = Boolean(visible);
          setPluginLayerVisibility(map, layer, Boolean(visible));
          hostBindings.syncLayers?.(resolvedId);
        }
      },

      remove(layerId, winId = null) {
        const fullId = String(layerId).startsWith(`plugin-${pluginId}-`)
          ? layerId
          : makePluginLayerId(pluginId, layerId);
        const { win, winId: resolvedId, map } = resolveWinAndMap(winId || trackedLayerEntries.get(fullId)?.winId);
        const layer = getLayerById(fullId, win || resolvedId);
        if (layer) {
          removePluginLayer(map, layer, win || resolvedId);
          trackedLayerEntries.delete(fullId);
          hostBindings.syncLayers?.(resolvedId);
          hostBindings.syncLegend?.(resolvedId);
        }
      },

      clearAll(winId = null) {
        for (const [fullId, info] of [...trackedLayerEntries.entries()]) {
          if (winId && info.winId !== winId) continue;
          const { win, map } = resolveWinAndMap(info.winId);
          const layer = getLayerById(fullId, win || info.winId);
          if (layer) removePluginLayer(map, layer, win || info.winId);
          trackedLayerEntries.delete(fullId);
          hostBindings.syncLayers?.(info.winId);
          hostBindings.syncLegend?.(info.winId);
        }
      },

      list(winId = null) {
        const { win, winId: resolvedId } = resolveWinAndMap(winId);
        return (getLayersForWindow(win || resolvedId) || []).filter((l) => l?.pluginId === pluginId);
      },
    },

    presets: {
      register(preset = {}) {
        if (!preset || !preset.id || typeof preset.onLoad !== "function") {
          throw new Error("ctx.presets.register requires { id, onLoad(req) }");
        }
        const presetId = String(preset.id).startsWith("plugin:") ? preset.id : `plugin:${pluginId}:${preset.id}`;
        const presetDef = {
          id: presetId,
          name: preset.name || preset.id,
          name_zh: preset.name_zh || preset.name || preset.id,
          category: preset.category || "Plugins",
          category_zh: preset.category_zh || "插件数据源",
          icon: preset.icon || manifest.icon || "🧩",
          hasLevel: preset.hasLevel !== undefined ? Boolean(preset.hasLevel) : false,
          levels: Array.isArray(preset.levels) ? preset.levels : undefined,
          defaultLevel: preset.defaultLevel ?? null,
          isObservation: preset.isObservation !== undefined ? Boolean(preset.isObservation) : true,
          isPlugin: true,
          pluginId,
          layers: [
            {
              id: `plugin-preset-${pluginId}-${preset.id}`,
              type: "plugin",
              pluginId,
              presetId,
              name: preset.name || preset.id,
            },
          ],
          _onLoad: preset.onLoad,
          _onUnload: preset.onUnload || null,
        };
        registerPluginPresetDef(presetDef);
        hostBindings.onPresetsChanged?.();

        const unregister = () => {
          unregisterPluginPresetDef(presetId);
          hostBindings.onPresetsChanged?.();
        };
        track(unregister);
        return unregister;
      },
    },

    map: {
      getActiveWindowId() {
        return resolveWinAndMap().winId;
      },

      getBounds(winId = null) {
        const { map } = resolveWinAndMap(winId);
        return typeof map?.getBounds === "function" ? map.getBounds().toArray() : null;
      },

      flyTo(opts = {}, winId = null) {
        const { map } = resolveWinAndMap(winId);
        if (map && typeof map.flyTo === "function") {
          map.flyTo(opts);
        }
      },

      onClick(cb, winId = null) {
        if (typeof cb !== "function") return () => {};
        const { map, winId: resolvedId } = resolveWinAndMap(winId);
        if (!map || typeof map.on !== "function") return () => {};
        const handler = (e) => {
          if (!e?.lngLat) return;
          try {
            cb({ lngLat: [e.lngLat.lng, e.lngLat.lat], winId: resolvedId });
          } catch (err) {
            console.warn(`[Plugin:${pluginId}] map.onClick error:`, err);
          }
        };
        map.on("click", handler);
        const off = () => {
          try { map.off?.("click", handler); } catch {}
        };
        track(off);
        return off;
      },

      onMoveEnd(cb, winId = null) {
        if (typeof cb !== "function") return () => {};
        const { map, winId: resolvedId } = resolveWinAndMap(winId);
        if (!map || typeof map.on !== "function") return () => {};
        const handler = () => {
          try {
            cb({
              bounds: typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
              zoom: typeof map.getZoom === "function" ? map.getZoom() : null,
              winId: resolvedId,
            });
          } catch (err) {
            console.warn(`[Plugin:${pluginId}] map.onMoveEnd error:`, err);
          }
        };
        map.on("moveend", handler);
        const off = () => {
          try { map.off?.("moveend", handler); } catch {}
        };
        track(off);
        return off;
      },
    },

    timeline: {
      getState(winId = null) {
        const { win, winId: resolvedId } = resolveWinAndMap(winId);
        const tl = hostBindings.getTimeline?.(resolvedId) || null;
        return {
          mode: tl?.currentMode || (win?.isObservation ? "obs" : "nwp"),
          period: win?.period ?? 24,
          cycle: win?.forecastCycle || tl?.currentInitCycle || null,
          obsTime: win?.obsTime || null,
          stepLength: win?.stepLength ?? tl?.currentStepLength ?? 6,
        };
      },

      onChange(cb) {
        if (typeof cb !== "function" || typeof hostBindings.subscribeTimeChange !== "function") {
          return () => {};
        }
        const off = hostBindings.subscribeTimeChange(cb);
        track(off);
        return off;
      },
    },

    ui: {
      async mountPanel(opts = {}) {
        const panelId = opts.id || "main";
        const key = `${pluginId}:${panelId}`;
        const panelCfg = manifest.panel || {};
        let html = opts.html;
        let css = opts.css;

        if (html === undefined && panelCfg.html) {
          const resp = await fetch(`${baseUrl}/${String(panelCfg.html).replace(/^\/+/, "")}`);
          html = resp.ok ? await resp.text() : "";
        }
        if (css === undefined && panelCfg.css) {
          const resp = await fetch(`${baseUrl}/${String(panelCfg.css).replace(/^\/+/, "")}`);
          css = resp.ok ? await resp.text() : "";
        }

        const locale = getGlobalLocale();
        const title = opts.title
          || (locale === "zh" ? (panelCfg.title_zh || manifest.name_zh) : null)
          || panelCfg.title
          || manifest.name
          || pluginId;

        let resolveReady;
        const readyPromise = new Promise((resolve) => {
          resolveReady = resolve;
        });

        const close = () => removePluginPanel(key);
        const setTitle = (nextTitle) => upsertPluginPanel({ key, title: nextTitle });

        upsertPluginPanel({
          key,
          pluginId,
          id: panelId,
          title,
          icon: opts.icon || manifest.icon || "🧩",
          html: html || "",
          css: css || "",
          width: opts.width || panelCfg.width || 340,
          height: opts.height || panelCfg.height || 400,
          dock: opts.dock || panelCfg.dock || "floating",
          onShadowReady: (shadowRoot) => {
            resolveReady({ root: shadowRoot, close, setTitle });
          },
          onClose: () => {
            removePluginPanel(key);
            opts.onClose?.();
          },
        });

        track(close);

        // In headless tests where PluginPanelHost isn't mounted, resolve synchronously
        if (typeof document === "undefined" || hostBindings.headlessPanel) {
          resolveReady({ root: null, close, setTitle });
        }

        return readyPromise;
      },

      closePanel(panelId = "main") {
        removePluginPanel(`${pluginId}:${panelId}`);
      },

      toast(type, message) {
        hostBindings.showToast?.(type || "info", String(message || ""));
      },

      getTheme() {
        if (typeof hostBindings.getTheme === "function") return hostBindings.getTheme();
        return (typeof document !== "undefined" && document.documentElement?.getAttribute?.("data-theme")) || "dark";
      },

      getLocale() {
        return getGlobalLocale();
      },
    },

    storage: {
      get(key, fallback = null) {
        return readStorageJSON(`${storagePrefix}${key}`, fallback);
      },
      set(key, value) {
        writeStorageJSON(`${storagePrefix}${key}`, value);
      },
      remove(key) {
        try {
          if (typeof localStorage !== "undefined") localStorage.removeItem(`${storagePrefix}${key}`);
        } catch {}
      },
    },

    settings: {
      getAll: buildSettings,
      get(key) {
        return buildSettings()[key];
      },
      set(key, value) {
        const next = { ...buildSettings(), [key]: value };
        writeStorageJSON(settingsKey, next);
        for (const cb of settingsListeners) {
          try { cb(next); } catch {}
        }
      },
      onChange(cb) {
        if (typeof cb !== "function") return () => {};
        settingsListeners.add(cb);
        const off = () => settingsListeners.delete(cb);
        track(off);
        return off;
      },
    },
  };

  if (manifest.permissions?.micapsApi) {
    ctx.micaps = {
      fetchTree: (path, limit = 100) => fetchTree(path, limit),
      fetchGrid: (path, file, level = null) => fetchGridData(path, file, level),
    };
  }

  return ctx;
}
