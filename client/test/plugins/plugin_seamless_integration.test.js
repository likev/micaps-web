import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { clearDataCache } from "../../src/api/apiClient.js";
import {
  loadPluginRecord,
  unloadPlugin,
  setPluginModuleImporter,
  emitPluginAutoRefreshTick,
  emitPluginThemeChange,
  shutdownAllPluginsForTests,
} from "../../src/plugins/pluginHost.js";
import {
  resetPluginRegistryForTests,
  getPluginPresetById,
} from "../../src/plugins/pluginRegistryCore.js";
import {
  uvToSpeedDir,
  normalizeWindBarbPoints,
  getPluginWindBarbsController,
} from "../../src/plugins/pluginWindBarbs.js";
import {
  applyPluginLayerConfig,
  setPluginLayerVisibility,
  removePluginLayer,
} from "../../src/plugins/pluginLayerAdapter.js";
import { checkAndAutoRefreshWindow } from "../../src/services/autoRefreshService.js";
import { getLayerById, clearLayersForWindow } from "../../src/lib/stores/layersCore.js";
import { createTimelineState } from "../../src/lib/stores/timelineCore.js";

function createMockMap() {
  const sources = new Map();
  const layers = new Map();
  const listeners = new Map();
  return {
    __basemapScheme: "dark",
    getZoom: () => 6,
    project: ([lon, lat]) => ({ x: (lon - 100) * 15, y: (45 - lat) * 15 }),
    getBounds: () => ({ toArray: () => [[100, 20], [125, 45]] }),
    addSource(id, def) {
      const src = {
        ...def,
        setData(nextData) {
          this.data = nextData;
        },
      };
      sources.set(id, src);
    },
    getSource: (id) => sources.get(id) || null,
    removeSource: (id) => sources.delete(id),
    addLayer(def) {
      layers.set(def.id, { ...def, layout: { ...(def.layout || {}) }, paint: { ...(def.paint || {}) } });
    },
    getLayer: (id) => layers.get(id) || null,
    removeLayer: (id) => layers.delete(id),
    setLayoutProperty(id, prop, val) {
      const l = layers.get(id);
      if (l) l.layout[prop] = val;
    },
    setPaintProperty(id, prop, val) {
      const l = layers.get(id);
      if (l) l.paint[prop] = val;
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    off(ev, fn) {
      listeners.get(ev)?.delete(fn);
    },
    getContainer: () => null,
    _sources: sources,
    _layers: layers,
  };
}

describe("Plugin Subsystem v1.1 Seamless Workstation Integration", () => {
  const winId = "win-plugin-v11";
  let win;
  let map;
  let timeline;

  beforeEach(async () => {
    clearDataCache();
    await shutdownAllPluginsForTests();
    resetPluginRegistryForTests();
    clearLayersForWindow(winId);
    map = createMockMap();
    timeline = createTimelineState(winId);
    win = { id: winId, winIdx: 0, map, level: null, period: 24, stepLength: 6, layers: [] };
  });

  afterEach(async () => {
    await shutdownAllPluginsForTests();
    resetPluginRegistryForTests();
    clearLayersForWindow(winId);
    clearDataCache();
  });

  test("uvToSpeedDir and normalizeWindBarbPoints convert U/V and speed/dir cleanly", () => {
    // Pure westerly wind blowing FROM 270 deg -> u = +10, v = 0
    const west = uvToSpeedDir(10, 0);
    expect(west.speed).toBeCloseTo(10, 5);
    expect(west.dir).toBeCloseTo(270, 5);

    // Pure northerly wind blowing FROM 0/360 deg -> u = 0, v = -8
    const north = uvToSpeedDir(0, -8);
    expect(north.speed).toBeCloseTo(8, 5);
    expect(north.dir === 0 || Math.abs(north.dir - 360) < 1e-6).toBe(true);

    const { points, stats } = normalizeWindBarbPoints([
      { lon: 112.45, lat: 34.62, speed: 15.2, dir: 300, name: "Luoyang" },
      { lon: 116.4, lat: 39.9, u: 6, v: 8, name: "Beijing" },
      { lon: "bad", lat: 35, speed: 5, dir: 90 },
    ]);
    expect(points).toHaveLength(2);
    expect(points[1].speed).toBeCloseTo(10, 5);
    expect(stats.min).toBeCloseTo(10, 5);
    expect(stats.max).toBeCloseTo(15.2, 5);
  });

  test("ctx.layers.addWindBarbs, addStations, and ctx.palettes live restyling work end-to-end", async () => {
    let capturedCtx = null;
    setPluginModuleImporter(async () => ({
      default: {
        activate(ctx) {
          capturedCtx = ctx;
        },
      },
    }));

    const rec = {
      id: "seamless-demo",
      enabled: true,
      entryUrl: "/plugins/seamless-demo/index.js",
      manifest: { id: "seamless-demo", name: "Seamless Demo" },
    };
    const { initPlugins } = await import("../../src/plugins/pluginHost.js");
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ plugins: [] }) });
    try {
      await initPlugins({
        getActiveWindow: () => win,
        getWindowById: () => win,
        getMapInstance: () => map,
        getTimeline: () => timeline,
        isAutoRefreshEnabled: () => true,
        headlessPanel: true,
      });
    } finally {
      globalThis.fetch = origFetch;
    }

    expect(await loadPluginRecord(rec)).toBe(true);
    expect(capturedCtx.apiVersion).toBe("1.1");

    // 1. Custom palette registration
    const cmName = capturedCtx.palettes.register("CUSTOM_TEST_RAIN", [
      { val: 0, color: [100, 200, 100, 255] },
      { val: 50, color: [0, 0, 255, 255] },
      { val: 100, color: [255, 0, 255, 255] },
    ]);
    expect(cmName).toBe("CUSTOM_TEST_RAIN");
    expect(capturedCtx.palettes.list()).toContain("CUSTOM_TEST_RAIN");
    expect(capturedCtx.palettes.get("CUSTOM_TEST_RAIN")).toHaveLength(3);
    expect(capturedCtx.palettes.getColor(50, "CUSTOM_TEST_RAIN", 0, 100)).toBeTruthy();

    // 2. Points layer + live palette / plotScale / labels restyle
    const ptsId = capturedCtx.layers.addPoints({
      id: "pts",
      name: "Test Rain Points",
      element: "RAIN",
      colormap: "TMP",
      points: [
        { lon: 112.4, lat: 34.6, val: 12 },
        { lon: 113.6, lat: 34.7, val: 65 },
      ],
      winId,
    });
    const ptsLayer = getLayerById(ptsId, win);
    expect(ptsLayer.colormap).toBe("TMP");
    await capturedCtx.layers.setConfig(ptsId, { colormap: "CUSTOM_TEST_RAIN", plotScale: 1.4, showLabels: false }, winId);
    expect(ptsLayer.colormap).toBe("CUSTOM_TEST_RAIN");
    expect(ptsLayer.config.plotScale).toBe(1.4);
    expect(map.getLayer(`${ptsId}-lbl`)?.layout?.visibility).toBe("none");

    // 3. Wind barbs layer + config update + visibility + removal
    const wbId = capturedCtx.layers.addWindBarbs({
      id: "gust",
      name: "Gust Wind Barbs",
      points: [
        { lon: 112.45, lat: 34.62, speed: 18.5, dir: 315, name: "Luoyang" },
        { lon: 113.65, lat: 34.72, speed: 9.2, dir: 270, name: "Zhengzhou" },
      ],
      winId,
    });
    const wbLayer = getLayerById(wbId, win);
    expect(wbLayer.type).toBe("plugin-wind-barbs");
    const ctrl = getPluginWindBarbsController(wbId);
    expect(ctrl).toBeTruthy();
    expect(ctrl.state.points).toHaveLength(2);

    await applyPluginLayerConfig(map, wbLayer, win, { plotScale: 1.35, colorBySpeed: false, opacity: 0.75 });
    expect(ctrl.state.plotScale).toBe(1.35);
    expect(ctrl.state.colorBySpeed).toBe(false);
    expect(ctrl.state.opacity).toBe(0.75);

    setPluginLayerVisibility(map, wbLayer, false);
    expect(ctrl.state.visible).toBe(false);

    removePluginLayer(map, wbLayer, win);
    expect(getPluginWindBarbsController(wbId)).toBeNull();
    expect(getLayerById(wbId, win)).toBeNull();

    // 4. Native station plot layer
    const stnId = capturedCtx.layers.addStations({
      id: "aws-stn",
      name: "AWS Stations",
      stations: [
        { lon: 112.45, lat: 34.62, temp: 22.5, wind_speed: 8.0, wind_dir: 180, name: "Luoyang" },
      ],
      winId,
    });
    const stnLayer = getLayerById(stnId, win);
    expect(stnLayer.type).toBe("station");
    expect(stnLayer.stationsGeoJSON.features).toHaveLength(1);
  });

  test("ctx.timeline, ctx.autoRefresh, ctx.ui.onThemeChange, and plugin preset auto-refresh integrate seamlessly", async () => {
    let tickCount = 0;
    let themeEvents = [];
    let checkCalls = 0;
    let autoRefreshCalls = 0;
    let hasNewData = false;
    let capturedCtx = null;

    setPluginModuleImporter(async () => ({
      default: {
        activate(ctx) {
          capturedCtx = ctx;
          ctx.autoRefresh.onTick(() => { tickCount++; });
          ctx.ui.onThemeChange((th) => { themeEvents.push(th); });
          ctx.presets.register({
            id: "live-obs",
            name: "Live Plugin Obs",
            isObservation: true,
            autoRefresh: true,
            async onLoad({ winId: wId }) {
              ctx.timeline.setObservationTimeline({
                files: ["20261211080000.000", "20261211090000.000", "20261211100000.000"],
                currentFile: "20261211100000.000",
                stepLength: 1,
                title: "Live Plugin Obs",
                winId: wId,
              });
            },
            async checkLatest() {
              checkCalls++;
              return hasNewData ? { hasUpdate: true, latestFile: "20261211110000.000" } : { hasUpdate: false };
            },
            async onAutoRefresh() {
              autoRefreshCalls++;
            },
          });
        },
      },
    }));

    const { initPlugins } = await import("../../src/plugins/pluginHost.js");
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ plugins: [] }) });
    try {
      await initPlugins({
        getActiveWindow: () => win,
        getWindowById: () => win,
        getMapInstance: () => map,
        getTimeline: () => timeline,
        isAutoRefreshEnabled: () => true,
        headlessPanel: true,
      });
    } finally {
      globalThis.fetch = origFetch;
    }

    await loadPluginRecord({
      id: "live-plug",
      enabled: true,
      entryUrl: "/plugins/live-plug/index.js",
      manifest: { id: "live-plug", name: "Live Plug" },
    });

    // Global auto-refresh tick & theme change events
    expect(capturedCtx.autoRefresh.isEnabled()).toBe(true);
    await emitPluginAutoRefreshTick({ winId, timestamp: Date.now() });
    emitPluginThemeChange("light");
    expect(tickCount).toBe(1);
    expect(themeEvents).toEqual(["light"]);

    // Plugin timeline setup via setObservationTimeline
    const preset = getPluginPresetById("plugin:live-plug:live-obs");
    win.activeGroup = preset;
    await preset._onLoad({ winId });
    expect(timeline.currentMode).toBe("obs");
    expect(timeline.obsFiles).toHaveLength(3);
    expect(timeline.currentObsIdx).toBe(2);
    expect(win.obsTime).toBe("20261211100000.000");

    // Auto-refresh skips when scrubbed back from latest scan
    timeline.currentObsIdx = 1;
    timeline.currentSliderObsIdx = 1;
    win.obsTime = "20261211090000.000";
    const rScrubbed = await checkAndAutoRefreshWindow(win, { enabled: true, timeline });
    expect(rScrubbed).toEqual({ refreshed: false, reason: "not-at-latest" });
    expect(checkCalls).toBe(0);

    // At latest scan, checkLatest returns false -> no reload
    timeline.currentObsIdx = 2;
    timeline.currentSliderObsIdx = 2;
    win.obsTime = "20261211100000.000";
    hasNewData = false;
    const rSame = await checkAndAutoRefreshWindow(win, { enabled: true, timeline });
    expect(rSame).toEqual({ refreshed: false, reason: "up-to-date" });
    expect(checkCalls).toBe(1);
    expect(autoRefreshCalls).toBe(0);

    // At latest scan, checkLatest returns true -> triggers silent onAutoRefresh
    hasNewData = true;
    const rNew = await checkAndAutoRefreshWindow(win, { enabled: true, timeline });
    expect(rNew.refreshed).toBe(true);
    expect(rNew.mode).toBe("plugin");
    expect(rNew.latestFile).toBe("20261211110000.000");
    expect(autoRefreshCalls).toBe(1);

    // Forecast timeline helper
    capturedCtx.timeline.setForecastTimeline({
      cycles: ["2026121108", "2026121020"],
      currentCycle: "2026121108",
      stepLength: 6,
      period: 24,
      winId,
    });
    expect(timeline.currentMode).toBe("nwp");
    expect(timeline.currentInitCycle).toBe("2026121108");
    expect(win.period).toBe(24);

    // Unloading disposes autoRefresh & theme listeners cleanly
    await unloadPlugin("live-plug");
    await emitPluginAutoRefreshTick({ winId, timestamp: Date.now() });
    emitPluginThemeChange("dark");
    expect(tickCount).toBe(1);
    expect(themeEvents).toEqual(["light"]);
  });
});
