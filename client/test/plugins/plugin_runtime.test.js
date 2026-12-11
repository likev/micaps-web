// plugin_runtime.test.js - Unit & integration tests for the MICAPS-Web JS/HTML/CSS plugin runtime

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  initPlugins,
  togglePlugin,
  reloadPlugins,
  executePluginPreset,
  setPluginModuleImporter,
  shutdownAllPluginsForTests,
  getActivePluginIds,
} from "../../src/plugins/pluginHost.js";
import {
  pluginCoreState,
  getPluginPresets,
  resetPluginRegistryForTests,
} from "../../src/plugins/pluginRegistryCore.js";
import {
  normalizePluginGridData,
  interpolatePointsToGrid,
} from "../../src/plugins/pluginLayerAdapter.js";
import { loadPresetGroup } from "../../src/services/presetLoader.js";
import { getLayersForWindow, clearWindowWeatherLayers } from "../../src/ui/layerControl.js";
import { buildLegendItems, clearLegends } from "../../src/ui/legend.js";
import { getCurrentActiveWinId, setCurrentActiveWinId } from "../../src/lib/stores/layersCore.js";

function makeResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

function createMockMap() {
  const sources = new Map();
  const layers = new Map();
  const handlers = new Map();
  return {
    _sources: sources,
    _layers: layers,
    getContainer: () => null,
    getSource: (id) => sources.get(id) || null,
    addSource: (id, def) => {
      const src = { ...def, _data: def.data, setData(d) { this.data = d; this._data = d; } };
      sources.set(id, src);
    },
    removeSource: (id) => sources.delete(id),
    getLayer: (id) => layers.get(id) || null,
    addLayer: (def, beforeId) => layers.set(def.id, { ...def, beforeId }),
    removeLayer: (id) => layers.delete(id),
    getBounds: () => ({
      getWest: () => 100,
      getEast: () => 130,
      getSouth: () => 20,
      getNorth: () => 45,
      toArray: () => [[100, 20], [130, 45]],
    }),
    getZoom: () => 5,
    getStyle: () => ({ layers: Array.from(layers.values()), sources: Object.fromEntries(sources.entries()) }),
    on: (ev, ...args) => {
      const cb = args[args.length - 1];
      if (!handlers.has(ev)) handlers.set(ev, []);
      handlers.get(ev).push(cb);
    },
    off: (ev, ...args) => {
      const cb = args[args.length - 1];
      if (handlers.has(ev)) handlers.set(ev, handlers.get(ev).filter((f) => f !== cb));
    },
    setLayoutProperty: (id, prop, val) => {
      const l = layers.get(id);
      if (l) { l.layout = { ...(l.layout || {}), [prop]: val }; }
    },
    setPaintProperty: (id, prop, val) => {
      const l = layers.get(id);
      if (l) { l.paint = { ...(l.paint || {}), [prop]: val }; }
    },
  };
}

describe("MICAPS-Web Plugin Subsystem Runtime", () => {
  let originalFetch;
  let originalActiveWinId;
  let win;
  let map;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalActiveWinId = getCurrentActiveWinId();
    map = createMockMap();
    win = {
      id: "win-plugin-test",
      winIdx: 0,
      loadSeq: 1,
      layers: [],
      map,
    };
  });

  afterEach(async () => {
    await shutdownAllPluginsForTests();
    resetPluginRegistryForTests();
    clearWindowWeatherLayers(win);
    clearLegends(win);
    setCurrentActiveWinId(originalActiveWinId);
    globalThis.fetch = originalFetch;
  });

  it("normalizes simplified { lons, lats, values } grids and interpolates lon/lat/val point lists via IDW", () => {
    const grid = normalizePluginGridData({
      lons: [110, 115, 120],
      lats: [30, 35, 40],
      values: [
        [10, 12, 14],
        [15, 17, 19],
        [20, 22, 24],
      ],
    });
    expect(grid.header.n_lon).toBe(3);
    expect(grid.header.n_lat).toBe(3);
    expect(grid.header.start_lon).toBe(110);
    expect(grid.header.end_lat).toBe(40);
    expect(grid.stats).toEqual({ min: 10, max: 24 });

    const idw = interpolatePointsToGrid([
      { lon: 114, lat: 34, val: 15 },
      { lon: 118, lat: 34, val: 20 },
      { lon: 116, lat: 38, val: 10 },
      { lon: 116, lat: 30, val: 25 },
    ], { nLon: 10, nLat: 10 });
    expect(idw.header.n_lon).toBe(10);
    expect(idw.header.n_lat).toBe(10);
    expect(idw.stats.min).toBeGreaterThanOrEqual(10);
    expect(idw.stats.max).toBeLessThanOrEqual(25);
  });

  it("isolates failing plugins, registers presets & layers, proxies HTTP, and auto-cleans on disable/reload", async () => {
    const proxyRequests = [];
    const discovered = [
      {
        id: "good-plugin",
        enabled: true,
        entryUrl: "/plugins/good-plugin/index.js?v=1",
        baseUrl: "/plugins/good-plugin",
        dataUrl: "/plugins/good-plugin/data",
        manifest: {
          id: "good-plugin",
          name: "Good Plugin",
          version: "1.0.0",
          permissions: { network: ["http://127.0.0.1:5000/*"], localFiles: true },
        },
      },
      {
        id: "broken-plugin",
        enabled: true,
        entryUrl: "/plugins/broken-plugin/index.js?v=1",
        baseUrl: "/plugins/broken-plugin",
        dataUrl: "/plugins/broken-plugin/data",
        manifest: { id: "broken-plugin", name: "Broken Plugin", version: "1.0.0" },
      },
    ];

    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === "/api/plugins") {
        return makeResponse({ plugins: discovered, proxyMode: "allowlist", allowLocal: true });
      }
      if (u === "/api/plugins/good-plugin/toggle") {
        const body = JSON.parse(init.body);
        discovered[0].enabled = body.enabled;
        return makeResponse({ status: "ok", plugin: discovered[0] });
      }
      if (u === "/api/plugins/reload") {
        return makeResponse({ status: "reloaded", plugins: discovered });
      }
      if (u.startsWith("/api/plugins/good-plugin/proxy?url=")) {
        proxyRequests.push(decodeURIComponent(u.split("url=")[1]));
        return makeResponse([
          { name: "Beijing", lon: 116.4, lat: 39.9, val: 12.5 },
          { name: "Shanghai", lon: 121.5, lat: 31.2, val: 19.8 },
          { name: "Guangzhou", lon: 113.3, lat: 23.1, val: 27.0 },
        ]);
      }
      return makeResponse({}, 404);
    };

    let deactivatedCount = 0;
    setPluginModuleImporter(async (entryUrl) => {
      if (entryUrl.includes("broken-plugin")) {
        return {
          default: {
            activate() {
              throw new Error("Simulated plugin crash");
            },
          },
        };
      }
      return {
        default: {
          activate(ctx) {
            ctx.presets.register({
              id: "remote-points",
              name: "Remote Points",
              async onLoad({ winId }) {
                const pts = await ctx.http.proxyJson("http://127.0.0.1:5000/api/points");
                ctx.layers.addPoints({
                  id: "pts",
                  name: "Remote Points",
                  points: pts,
                  colormap: "TMP",
                  unit: "°C",
                  winId,
                });
              },
            });
          },
          deactivate() {
            deactivatedCount++;
          },
        },
      };
    });

    await initPlugins({
      getActiveWindow: () => win,
      getWindowById: (id) => (id === win.id ? win : null),
      getMapInstance: (id) => (id === win.id ? map : null),
      headlessPanel: true,
    });

    // Broken plugin failed cleanly without blocking good-plugin
    expect(getActivePluginIds()).toEqual(["good-plugin"]);
    expect(pluginCoreState.runtimeStatus["good-plugin"].state).toBe("active");
    expect(pluginCoreState.runtimeStatus["broken-plugin"].state).toBe("error");
    expect(pluginCoreState.runtimeStatus["broken-plugin"].error).toContain("Simulated plugin crash");

    // Preset registered and loadable via native loadPresetGroup
    const presets = getPluginPresets();
    expect(presets.length).toBe(1);
    expect(presets[0].id).toBe("plugin:good-plugin:remote-points");
    expect(presets[0].category).toBe("Plugins");

    await loadPresetGroup(map, presets[0], null, null, win, false, 1);
    expect(proxyRequests).toEqual(["http://127.0.0.1:5000/api/points"]);

    const liveLayers = getLayersForWindow(win).filter((l) => l.pluginId === "good-plugin");
    expect(liveLayers.length).toBe(1);
    expect(liveLayers[0].type).toBe("plugin-geojson");
    expect(map.getSource("plugin-good-plugin-pts-src")._data.features.length).toBe(3);
    expect(buildLegendItems(win).length).toBe(1);

    // Toggling good-plugin OFF automatically calls deactivate() and removes map layers, presets, and legends!
    await togglePlugin("good-plugin", false);
    expect(deactivatedCount).toBe(1);
    expect(getActivePluginIds()).toEqual([]);
    expect(getPluginPresets().length).toBe(0);
    expect(getLayersForWindow(win).filter((l) => l.pluginId === "good-plugin").length).toBe(0);
    expect(map.getSource("plugin-good-plugin-pts-src")).toBeNull();
    expect(buildLegendItems(win).length).toBe(0);

    // Re-enabling and reloading re-registers preset cleanly
    await togglePlugin("good-plugin", true);
    expect(getPluginPresets().length).toBe(1);
    await reloadPlugins();
    expect(getActivePluginIds()).toEqual(["good-plugin"]);
    expect(getPluginPresets().length).toBe(1);
  });

  it("starter plugin server/plugins/local-point-grid-demo activates and loads both sample points and 2D grid", async () => {
    const demoDir = path.resolve(import.meta.dir, "../../../server/plugins/local-point-grid-demo");
    const manifest = JSON.parse(fs.readFileSync(path.join(demoDir, "plugin.json"), "utf8"));
    const samplePoints = JSON.parse(fs.readFileSync(path.join(demoDir, "data/sample_points.json"), "utf8"));
    const sampleGrid = JSON.parse(fs.readFileSync(path.join(demoDir, "data/sample_grid.json"), "utf8"));
    const sampleWind = JSON.parse(fs.readFileSync(path.join(demoDir, "data/sample_wind.json"), "utf8"));
    const demoMod = await import(path.join(demoDir, "index.js"));

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u === "/api/plugins") {
        return makeResponse({
          plugins: [{
            id: manifest.id,
            enabled: true,
            entryUrl: "/plugins/local-point-grid-demo/index.js?v=test",
            baseUrl: "/plugins/local-point-grid-demo",
            dataUrl: "/plugins/local-point-grid-demo/data",
            manifest,
          }],
        });
      }
      if (u.endsWith("/data/sample_points.json")) return makeResponse(samplePoints);
      if (u.endsWith("/data/sample_grid.json")) return makeResponse(sampleGrid);
      if (u.endsWith("/data/sample_wind.json")) return makeResponse(sampleWind);
      return makeResponse({}, 404);
    };

    setPluginModuleImporter(async () => demoMod);

    await initPlugins({
      getActiveWindow: () => win,
      getWindowById: (id) => (id === win.id ? win : null),
      getMapInstance: (id) => (id === win.id ? map : null),
      headlessPanel: true,
    });

    const presets = getPluginPresets();
    expect(presets.map((p) => p.id)).toEqual([
      "plugin:local-point-grid-demo:sample-points",
      "plugin:local-point-grid-demo:sample-grid",
      "plugin:local-point-grid-demo:sample-wind-barbs",
    ]);

    // Execute sample-points preset
    await executePluginPreset(presets[0], { winId: win.id });
    expect(map.getSource("plugin-local-point-grid-demo-points-src")._data.features.length).toBe(15);

    // Execute sample-grid preset -> native contours & shading rendered!
    await executePluginPreset(presets[1], { winId: win.id });
    const gridLayer = getLayersForWindow(win).find((l) => l.id === "plugin-local-point-grid-demo-grid");
    expect(gridLayer).toBeTruthy();
    expect(gridLayer.type).toBe("contour");
    expect(gridLayer.gridData.header.n_lon).toBe(9);
    expect(gridLayer.gridData.header.n_lat).toBe(9);

    // Execute sample-wind-barbs preset -> CMA metric wind barbs rendered!
    await executePluginPreset(presets[2], { winId: win.id });
    const wbLayer = getLayersForWindow(win).find((l) => l.id === "plugin-local-point-grid-demo-wind-barbs");
    expect(wbLayer).toBeTruthy();
    expect(wbLayer.type).toBe("plugin-wind-barbs");
  });
});
