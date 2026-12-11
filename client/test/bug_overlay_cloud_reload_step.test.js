import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { loadPresetGroup } from "../src/services/presetLoader.js";
import { clearDataCache } from "../src/api/apiClient.js";

function createMockMap() {
  const sources = new Map();
  const layers = new Map();
  return {
    __basemapScheme: "dark",
    isStyleLoaded: () => true,
    getStyle: () => ({ layers: Array.from(layers.values()), sources: Object.fromEntries(sources) }),
    getLayer: (id) => layers.get(id) || null,
    addLayer: (l) => layers.set(l.id, l),
    removeLayer: (id) => layers.delete(id),
    getSource: (id) => sources.get(id) || null,
    addSource: (id, s) => sources.set(id, { ...s, setData(d) { this.data = d; } }),
    removeSource: (id) => sources.delete(id),
    setLayoutProperty: () => {},
    setPaintProperty: () => {},
    getLayoutProperty: () => "visible",
    getBounds: () => ({ getWest: () => 70, getEast: () => 140, getSouth: () => 15, getNorth: () => 55 }),
    getZoom: () => 4.5,
    project: ([lon, lat]) => ({ x: lon * 5, y: lat * 5 }),
    unproject: ([x, y]) => ({ lng: x / 5, lat: y / 5 }),
    getContainer: () => null,
    on: () => {},
    off: () => {},
    once: () => {},
  };
}

describe("Overlay mode btn-reload-preset preserves focused Cloud timeline & stepLength", () => {
  let origFetch;

  beforeEach(() => {
    clearDataCache();
    origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        if (u.includes("SATELLITE") || u.includes("FY4B")) {
          return new Response(JSON.stringify([
            { name: "C013_20261211180000_FY4B.AWX", size: 50000 },
            { name: "C013_20261211181500_FY4B.AWX", size: 50000 },
            { name: "C013_20261211183000_FY4B.AWX", size: 50000 },
            { name: "C013_20261211184500_FY4B.AWX", size: 50000 },
            { name: "C013_20261211190000_FY4B.AWX", size: 50000 },
          ]), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (u.includes("UPPER_AIR")) {
          return new Response(JSON.stringify([
            { name: "20261210080000.000", size: 20000 },
            { name: "20261210200000.000", size: 20000 },
            { name: "20261211080000.000", size: 20000 },
            { name: "20261211200000.000", size: 20000 },
          ]), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (u.includes("SURFACE")) {
          return new Response(JSON.stringify([
            { name: "20261211140000.000", size: 20000 },
            { name: "20261211170000.000", size: 20000 },
            { name: "20261211200000.000", size: 20000 },
          ]), { status: 200, headers: { "Content-Type": "application/json" } });
        }
      }
      if (u.includes("/api/data/station")) {
        return new Response(JSON.stringify({
          type: "FeatureCollection",
          features: [
            { type: "Feature", geometry: { type: "Point", coordinates: [110, 34] }, properties: { station_id: "57073", slp: 1020, temperature: 5, height: 564 } },
            { type: "Feature", geometry: { type: "Point", coordinates: [116, 39] }, properties: { station_id: "54511", slp: 1025, temperature: -2, height: 556 } },
            { type: "Feature", geometry: { type: "Point", coordinates: [121, 31] }, properties: { station_id: "58362", slp: 1022, temperature: 8, height: 572 } },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("/api/data/grid")) {
        return new Response(JSON.stringify({
          header: { start_lon: 70, end_lon: 140, start_lat: 15, end_lat: 55, n_lon: 4, n_lat: 4, d_lon: 20, d_lat: 12 },
          values: new Array(16).fill(250),
          stats: { min: 220, max: 290 },
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    };
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearDataCache();
  });

  test("Upper-Air + Cloud (Cloud focused, 15m step): reload keeps Cloud timeline & 0.25h step", async () => {
    const map = createMockMap();
    const mergedGroup = {
      id: "composite-upperair-500+fy4b-ir",
      name: "Upper-Air + FY-4B Cloud",
      isObservation: true,
      isOverlay: true,
      hasLevel: true,
      focusedGroupId: "fy4b-ir",
      layers: [
        {
          id: "upperair-obs-500",
          groupId: "composite-upperair-500",
          type: "station",
          model: "UPPER_AIR",
          element: "PLOT",
          level: 500,
          path: "UPPER_AIR/PLOT/500",
          visible: true,
        },
        {
          id: "fy4b-ir-c013",
          groupId: "fy4b-ir",
          type: "contour",
          model: "SATELLITE",
          element: "FY4B",
          level: 13,
          path: "SATELLITE/FY4B/L1/CHINA",
          isObservation: true,
          visible: true,
          render: { showRaster: true, showFill: false, showLine: false },
          sampleTimes: ["C013_20261211180000_FY4B.AWX"],
        },
      ],
    };

    const win = {
      id: "tab-1-win-0",
      winIdx: 0,
      isObservation: true,
      level: 13,
      stepLength: 0.25,
      focusedGroupId: "fy4b-ir",
      activeGroup: mergedGroup,
      // Simulate App.svelte clearing obs timeline right before reload
      obsTime: null,
      _obsTimeline: null,
      _obsTimelinePath: null,
      loadSeq: 1,
    };

    await loadPresetGroup(map, mergedGroup, 24, 13, win, false, 1, { preserveStep: true, isReload: true });

    expect(win._obsTimelinePath).toBe("SATELLITE/FY4B/L1/CHINA");
    expect(win._obsTimeline?.isUpper).toBe(false);
    expect(win._obsTimeline?.stepLength).toBe(0.25);
    expect(win.stepLength).toBe(0.25);
    expect(win.obsTime).toBe("C013_20261211190000_FY4B.AWX");
    // Fresh file list was fetched on reload (not stuck on old 1-item sampleTimes)
    expect(mergedGroup.layers[1].sampleTimes.length).toBe(5);
  });

  test("Surface + Cloud (Cloud focused, 15m step): reload keeps Cloud timeline & 0.25h step", async () => {
    const map = createMockMap();
    const mergedGroup = {
      id: "composite-surface+fy4b-ir",
      name: "Surface + FY-4B Cloud",
      isObservation: true,
      isOverlay: true,
      hasLevel: true,
      focusedGroupId: "fy4b-ir",
      layers: [
        {
          id: "surface-obs",
          groupId: "composite-surface",
          type: "station",
          model: "SURFACE",
          element: "PLOT_GLOBAL_3H",
          path: "SURFACE/PLOT_GLOBAL_3H",
          visible: true,
        },
        {
          id: "fy4b-ir-c013",
          groupId: "fy4b-ir",
          type: "contour",
          model: "SATELLITE",
          element: "FY4B",
          level: 13,
          path: "SATELLITE/FY4B/L1/CHINA",
          isObservation: true,
          visible: true,
          render: { showRaster: true, showFill: false, showLine: false },
        },
      ],
    };

    const win = {
      id: "tab-1-win-1",
      winIdx: 0,
      isObservation: true,
      level: 13,
      stepLength: 0.25,
      focusedGroupId: "fy4b-ir",
      activeGroup: mergedGroup,
      obsTime: null,
      _obsTimeline: null,
      _obsTimelinePath: null,
      loadSeq: 1,
    };

    await loadPresetGroup(map, mergedGroup, 24, 13, win, false, 1, { preserveStep: true, isReload: true });

    expect(win._obsTimelinePath).toBe("SATELLITE/FY4B/L1/CHINA");
    expect(win._obsTimeline?.stepLength).toBe(0.25);
    expect(win.stepLength).toBe(0.25);
    expect(win.obsTime).toBe("C013_20261211190000_FY4B.AWX");
  });

  test("Upper-Air + Cloud (Upper-Air focused, 6h step): reload keeps Upper-Air timeline & 6h step", async () => {
    const map = createMockMap();
    const mergedGroup = {
      id: "composite-upperair-500+fy4b-ir",
      name: "Upper-Air + FY-4B Cloud",
      isObservation: true,
      isOverlay: true,
      hasLevel: true,
      focusedGroupId: "composite-upperair-500",
      layers: [
        {
          id: "upperair-obs-500",
          groupId: "composite-upperair-500",
          type: "station",
          model: "UPPER_AIR",
          element: "PLOT",
          level: 500,
          path: "UPPER_AIR/PLOT/500",
          visible: true,
        },
        {
          id: "fy4b-ir-c013",
          groupId: "fy4b-ir",
          type: "contour",
          model: "SATELLITE",
          element: "FY4B",
          level: 13,
          path: "SATELLITE/FY4B/L1/CHINA",
          isObservation: true,
          visible: true,
          render: { showRaster: true, showFill: false, showLine: false },
        },
      ],
    };

    const win = {
      id: "tab-1-win-2",
      winIdx: 0,
      isObservation: true,
      level: 500,
      stepLength: 6,
      focusedGroupId: "composite-upperair-500",
      activeGroup: mergedGroup,
      obsTime: null,
      _obsTimeline: null,
      _obsTimelinePath: null,
      loadSeq: 1,
    };

    await loadPresetGroup(map, mergedGroup, 24, 500, win, false, 1, { preserveStep: true, isReload: true });

    expect(win._obsTimelinePath).toBe("UPPER_AIR/PLOT/500");
    expect(win._obsTimeline?.isUpper).toBe(true);
    expect(win._obsTimeline?.stepLength).toBe(6);
    expect(win.stepLength).toBe(6);
    expect(win.obsTime).toBe("20261211200000.000");
  });
});
