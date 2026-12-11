// pluginHost.js - Discovers, loads, isolates, and reloads JS/HTML/CSS plugins from server/plugins/

import {
  pluginCoreState,
  setDiscoveredPlugins,
  setPluginRuntimeStatus,
  unregisterAllPresetsForPlugin,
  removeAllPanelsForPlugin,
  getPluginPresetById,
  notifyPluginRegistry,
} from "./pluginRegistryCore.js";
import { createPluginContext } from "./pluginContext.js";

const activePlugins = new Map(); // pluginId -> { record, module, ctx, disposables, abortControllers }
const timeChangeListeners = new Set();
const autoRefreshListeners = new Set();
const themeChangeListeners = new Set();
let hostBindings = {};
let initialized = false;

async function defaultModuleImporter(url) {
  return import(/* @vite-ignore */ url);
}

let moduleImporter = defaultModuleImporter;

export function setPluginModuleImporter(fn) {
  moduleImporter = typeof fn === "function" ? fn : defaultModuleImporter;
}

export function emitPluginTimeChange(event) {
  for (const cb of timeChangeListeners) {
    try {
      cb(event);
    } catch (e) {
      console.warn("[PluginHost] timeline listener error:", e);
    }
  }
}

export async function emitPluginAutoRefreshTick(info = {}) {
  const tasks = [];
  for (const cb of autoRefreshListeners) {
    tasks.push(
      Promise.resolve()
        .then(() => cb(info))
        .catch((e) => console.warn("[PluginHost] autoRefresh listener error:", e))
    );
  }
  await Promise.allSettled(tasks);
}

export function emitPluginThemeChange(theme) {
  for (const cb of themeChangeListeners) {
    try {
      cb(theme);
    } catch (e) {
      console.warn("[PluginHost] theme listener error:", e);
    }
  }
}

function getEffectiveBindings() {
  return {
    ...hostBindings,
    subscribeTimeChange(cb) {
      timeChangeListeners.add(cb);
      return () => timeChangeListeners.delete(cb);
    },
    subscribeAutoRefresh(cb) {
      autoRefreshListeners.add(cb);
      return () => autoRefreshListeners.delete(cb);
    },
    subscribeThemeChange(cb) {
      themeChangeListeners.add(cb);
      return () => themeChangeListeners.delete(cb);
    },
  };
}

export async function initPlugins(bindings = {}) {
  hostBindings = bindings || {};
  initialized = true;
  pluginCoreState.loading = true;
  pluginCoreState.error = null;
  notifyPluginRegistry();

  try {
    const resp = await fetch("/api/plugins", { headers: { Accept: "application/json" } });
    if (!resp.ok) {
      // Server may not support plugins (e.g. legacy mock server) — degrade quietly
      pluginCoreState.loading = false;
      notifyPluginRegistry();
      return [];
    }
    const data = await resp.json();
    const list = Array.isArray(data?.plugins) ? data.plugins : [];
    setDiscoveredPlugins(list, { proxyMode: data?.proxyMode, allowLocal: data?.allowLocal });

    await Promise.allSettled(
      list.map((rec) => {
        if (rec.error) {
          setPluginRuntimeStatus(rec.id, { state: "error", error: rec.error });
          return Promise.resolve();
        }
        if (!rec.enabled) {
          setPluginRuntimeStatus(rec.id, { state: "disabled" });
          return Promise.resolve();
        }
        return loadPluginRecord(rec);
      })
    );

    return list;
  } catch (err) {
    pluginCoreState.error = err?.message || String(err);
    console.warn("[PluginHost] Failed to discover plugins:", err);
    return [];
  } finally {
    pluginCoreState.loading = false;
    notifyPluginRegistry();
  }
}

export async function loadPluginRecord(record) {
  if (!record || !record.id) return false;
  const id = record.id;

  if (activePlugins.has(id)) {
    await unloadPlugin(id);
  }
  if (record.error) {
    setPluginRuntimeStatus(id, { state: "error", error: record.error });
    return false;
  }
  if (!record.entryUrl) {
    setPluginRuntimeStatus(id, { state: "error", error: "Missing plugin entryUrl" });
    return false;
  }

  setPluginRuntimeStatus(id, { state: "loading" });
  const disposables = [];
  const abortControllers = new Set();

  try {
    const imported = await moduleImporter(record.entryUrl);
    const pluginMod = imported?.default || imported;
    if (!pluginMod || typeof pluginMod.activate !== "function") {
      throw new Error("Plugin module must export default { activate(ctx) }");
    }

    const ctx = createPluginContext(record, getEffectiveBindings(), disposables);
    const entry = { record, module: pluginMod, ctx, disposables, abortControllers };
    activePlugins.set(id, entry);

    await pluginMod.activate(ctx);

    if (record.manifest?.panel?.defaultOpen) {
      await openPluginPanel(id);
    }

    setPluginRuntimeStatus(id, { state: "active" });
    return true;
  } catch (err) {
    console.error(`[PluginHost] Failed to activate plugin "${id}":`, err);
    await runDisposables(id, disposables, abortControllers);
    activePlugins.delete(id);
    setPluginRuntimeStatus(id, { state: "error", error: err?.message || String(err) });
    return false;
  }
}

async function runDisposables(pluginId, disposables, abortControllers) {
  if (abortControllers) {
    for (const ac of abortControllers) {
      try { ac.abort(); } catch {}
    }
    abortControllers.clear();
  }
  for (let i = disposables.length - 1; i >= 0; i--) {
    try {
      disposables[i]();
    } catch (e) {
      console.warn(`[PluginHost] Disposable cleanup error for "${pluginId}":`, e);
    }
  }
  disposables.length = 0;
  unregisterAllPresetsForPlugin(pluginId);
  removeAllPanelsForPlugin(pluginId);
}

export async function unloadPlugin(pluginId) {
  const entry = activePlugins.get(pluginId);
  if (!entry) {
    unregisterAllPresetsForPlugin(pluginId);
    removeAllPanelsForPlugin(pluginId);
    return;
  }
  activePlugins.delete(pluginId);

  try {
    if (typeof entry.module?.deactivate === "function") {
      await entry.module.deactivate(entry.ctx);
    }
  } catch (err) {
    console.warn(`[PluginHost] Plugin "${pluginId}" deactivate() threw:`, err);
  }
  await runDisposables(pluginId, entry.disposables, entry.abortControllers);
  hostBindings.onPresetsChanged?.();
}

export async function togglePlugin(pluginId, enabled) {
  const resp = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/toggle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: Boolean(enabled) }),
  });
  if (!resp.ok) {
    throw new Error(`Failed to toggle plugin ${pluginId}: HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const updated = data?.plugin;

  const nextList = pluginCoreState.plugins.map((p) =>
    p.id === pluginId ? { ...p, ...(updated || {}), enabled: Boolean(enabled) } : p
  );
  setDiscoveredPlugins(nextList);

  if (enabled) {
    const rec = nextList.find((p) => p.id === pluginId);
    if (rec) await loadPluginRecord(rec);
  } else {
    await unloadPlugin(pluginId);
    setPluginRuntimeStatus(pluginId, { state: "disabled" });
  }
}

export async function reloadPlugins() {
  pluginCoreState.loading = true;
  pluginCoreState.error = null;
  notifyPluginRegistry();

  try {
    for (const id of [...activePlugins.keys()]) {
      await unloadPlugin(id);
    }
    const resp = await fetch("/api/plugins/reload", { method: "POST" });
    if (!resp.ok) {
      throw new Error(`Reload plugins failed: HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const list = Array.isArray(data?.plugins) ? data.plugins : [];
    setDiscoveredPlugins(list);

    await Promise.allSettled(
      list.map((rec) => {
        if (rec.error) {
          setPluginRuntimeStatus(rec.id, { state: "error", error: rec.error });
          return Promise.resolve();
        }
        if (!rec.enabled) {
          setPluginRuntimeStatus(rec.id, { state: "disabled" });
          return Promise.resolve();
        }
        return loadPluginRecord(rec);
      })
    );
    hostBindings.onPresetsChanged?.();
    return list;
  } catch (err) {
    pluginCoreState.error = err?.message || String(err);
    throw err;
  } finally {
    pluginCoreState.loading = false;
    notifyPluginRegistry();
  }
}

export async function openPluginPanel(pluginId) {
  const entry = activePlugins.get(pluginId);
  if (!entry) return false;
  if (typeof entry.module?.openPanel === "function") {
    await entry.module.openPanel(entry.ctx);
    return true;
  }
  if (entry.record.manifest?.panel?.html) {
    await entry.ctx.ui.mountPanel();
    return true;
  }
  return false;
}

export async function executePluginPreset(presetOrId, req = {}) {
  const preset = typeof presetOrId === "string"
    ? getPluginPresetById(presetOrId)
    : (presetOrId?._onLoad ? presetOrId : getPluginPresetById(presetOrId?.id));

  if (!preset || typeof preset._onLoad !== "function") {
    throw new Error(`Plugin preset "${presetOrId?.id || presetOrId}" is not registered or plugin is disabled`);
  }
  const entry = activePlugins.get(preset.pluginId);
  const ac = new AbortController();
  entry?.abortControllers?.add(ac);

  try {
    await preset._onLoad({
      winId: req.winId || null,
      period: req.period ?? null,
      level: req.level ?? null,
      obsTime: req.obsTime ?? null,
      cycle: req.cycle ?? null,
      stepLength: req.stepLength ?? null,
      isTimeStep: Boolean(req.isTimeStep),
      isReload: Boolean(req.isReload),
      isAutoRefresh: Boolean(req.isAutoRefresh),
      preserveVisibility: Boolean(req.preserveVisibility),
      silent: Boolean(req.silent),
      signal: ac.signal,
    });
  } finally {
    entry?.abortControllers?.delete(ac);
  }
}

export async function checkAndRefreshPluginPreset(presetOrId, req = {}) {
  const preset = typeof presetOrId === "string"
    ? getPluginPresetById(presetOrId)
    : (presetOrId?._onLoad ? presetOrId : getPluginPresetById(presetOrId?.id));
  if (!preset || (!preset.autoRefresh && !preset._onAutoRefresh && !preset._checkLatest)) {
    return { refreshed: false, reason: "plugin-no-autorefresh" };
  }
  const entry = activePlugins.get(preset.pluginId);
  const ac = new AbortController();
  entry?.abortControllers?.add(ac);
  const payload = {
    winId: req.winId || null,
    period: req.period ?? null,
    level: req.level ?? null,
    obsTime: req.obsTime ?? null,
    cycle: req.cycle ?? null,
    stepLength: req.stepLength ?? null,
    isReload: true,
    isAutoRefresh: true,
    preserveStep: true,
    preserveVisibility: true,
    silent: true,
    signal: ac.signal,
  };
  try {
    if (typeof preset._checkLatest === "function") {
      const checkRes = await preset._checkLatest(payload);
      const hasUpdate = typeof checkRes === "object" && checkRes !== null
        ? Boolean(checkRes.hasUpdate)
        : Boolean(checkRes);
      if (!hasUpdate) {
        return { refreshed: false, reason: "up-to-date" };
      }
      if (typeof checkRes === "object" && checkRes?.latestFile) {
        payload.latestFile = checkRes.latestFile;
      }
    }
    if (typeof preset._onAutoRefresh === "function") {
      await preset._onAutoRefresh(payload);
    } else if (typeof preset._onLoad === "function") {
      await preset._onLoad(payload);
    }
    return { refreshed: true, mode: "plugin", latestFile: payload.latestFile || null };
  } finally {
    entry?.abortControllers?.delete(ac);
  }
}

export function getActivePluginIds() {
  return [...activePlugins.keys()];
}

export function isPluginHostInitialized() {
  return initialized;
}

export async function shutdownAllPluginsForTests() {
  for (const id of [...activePlugins.keys()]) {
    await unloadPlugin(id);
  }
  timeChangeListeners.clear();
  autoRefreshListeners.clear();
  themeChangeListeners.clear();
  initialized = false;
  moduleImporter = defaultModuleImporter;
}
