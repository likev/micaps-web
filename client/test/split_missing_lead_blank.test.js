// split_missing_lead_blank.test.js - Verifies layout-split-model & layout-split-step
// blank windows cleanly (no stale 72h data, no fallback, no error toast) when a model
// has no data at a requested forecast lead time (e.g. +84h).

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { loadWeatherField } from "../src/services/weatherLoader.js";
import { loadPresetGroup } from "../src/services/presetLoader.js";
import { clearDataCache } from "../src/api/apiClient.js";
import { getLayerById, clearWindowWeatherLayers } from "../src/ui/layerControl.js";
import { getCurrentActiveWinId, setCurrentActiveWinId } from "../src/lib/stores/layersCore.js";
import { getLayerDOMIds } from "../src/layers/contourLayer.js";
import { getRasterDOMIds } from "../src/layers/rasterLayer.js";
import { buildLegendItems, clearLegends } from "../src/ui/legend.js";
import { cancelScheduledPrefetch } from "../src/services/prefetchService.js";
import { tabsState } from "../src/ui/tabWindowManager.js";

function makeGridPayload(baseVal = 560) {
  const nLon = 10;
  const nLat = 10;
  const values = Array.from({ length: nLat }, (_, j) =>
    Array.from({ length: nLon }, (_, i) => baseVal + i * 2 + j * 1.5)
  );
  return {
    type: "grid",
    header: {
      start_lon: 100,
      end_lon: 127,
      start_lat: 20,
      end_lat: 47,
      dx: 3,
      dy: 3,
      n_lon: nLon,
      n_lat: nLat,
    },
    values,
    stats: { min: baseVal, max: baseVal + 31.5 },
  };
}

function makeWindGridPayload() {
  const nLon = 8;
  const nLat = 8;
  const u = Array.from({ length: nLat }, () => Array.from({ length: nLon }, () => 12));
  const v = Array.from({ length: nLat }, () => Array.from({ length: nLon }, () => -6));
  return {
    type: "grid_uv",
    header: {
      start_lon: 100,
      end_lon: 121,
      start_lat: 20,
      end_lat: 41,
      dx: 3,
      dy: 3,
      n_lon: nLon,
      n_lat: nLat,
    },
    u,
    v,
    stats: { min: 0, max: 20 },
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
      const src = {
        ...def,
        _data: def.data,
        setData(d) {
          this.data = d;
          this._data = d;
        },
      };
      sources.set(id, src);
    },
    removeSource: (id) => sources.delete(id),
    getLayer: (id) => layers.get(id) || null,
    addLayer: (def, beforeId) => layers.set(def.id, { ...def, beforeId }),
    removeLayer: (id) => layers.delete(id),
    getBounds: () => ({
      getWest: () => 95,
      getEast: () => 135,
      getSouth: () => 15,
      getNorth: () => 50,
      toArray: () => [[95, 15], [135, 50]],
    }),
    getZoom: () => 4,
    getStyle: () => ({
      layers: Array.from(layers.values()),
      sources: Object.fromEntries(sources.entries()),
    }),
    on: (ev, cb) => {
      if (!handlers.has(ev)) handlers.set(ev, []);
      handlers.get(ev).push(cb);
    },
    off: (ev, cb) => {
      if (handlers.has(ev)) {
        handlers.set(ev, handlers.get(ev).filter((f) => f !== cb));
      }
    },
    setLayoutProperty: (id, prop, val) => {
      const lyr = layers.get(id);
      if (lyr) {
        if (!lyr.layout) lyr.layout = {};
        lyr.layout[prop] = val;
      }
    },
    setPaintProperty: (id, prop, val) => {
      const lyr = layers.get(id);
      if (lyr) {
        if (!lyr.paint) lyr.paint = {};
        lyr.paint[prop] = val;
      }
    },
  };
}

function makeResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Not Found",
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

describe("Split-model / Split-step missing lead time blanks cleanly", () => {
  let originalFetch;
  let originalDocument;
  let originalTabs;
  let originalActiveWinId;
  let createdWins = [];
  let toastMessages = [];

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalDocument = globalThis.document;
    originalTabs = tabsState.tabs ? [...tabsState.tabs] : [];
    originalActiveWinId = getCurrentActiveWinId();
    createdWins = [];
    toastMessages = [];
    clearDataCache();

    // Minimal DOM stubs for legend/raster/toast inspection
    const errorToastEl = {
      id: "error-toast",
      style: {},
      _text: "",
      get textContent() {
        return this._text;
      },
      set textContent(v) {
        this._text = String(v || "");
        if (this._text) toastMessages.push(this._text);
      },
      setAttribute() {},
      classList: {
        add() {},
        remove() {},
        toggle() {},
      },
    };
    globalThis.document = {
      body: {
        appendChild() {},
      },
      getElementById(id) {
        if (id === "error-toast") return errorToastEl;
        return null;
      },
      createElement(tag) {
        if (tag === "canvas") {
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
              putImageData: () => {},
            }),
            toDataURL: () => "data:image/png;base64,mock",
          };
        }
        return {
          className: "",
          textContent: "",
          style: {},
          setAttribute() {},
          classList: { add() {}, remove() {}, toggle() {} },
          appendChild() {},
          addEventListener() {},
          remove() {},
        };
      },
    };
  });

  afterEach(() => {
    for (const w of createdWins) {
      cancelScheduledPrefetch(w);
      clearWindowWeatherLayers(w);
      clearLegends(w);
    }
    tabsState.tabs = originalTabs;
    setCurrentActiveWinId(originalActiveWinId);
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
    clearDataCache();
  });

  it("split-model: blanks 72h contours/raster/legend when stepping to 84h and catalog ends at 72h (no fallback, no toast)", async () => {
    const map = createMockMap();
    const win = {
      id: "win-split-model-tree",
      model: "BEIJING_MR",
      level: 500,
      period: 72,
      forecastCycle: "2026121108",
      allocMode: "model",
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(win);

    const dataRequests = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        return makeResponse([
          { name: "2026121108.060", size: 100 },
          { name: "2026121108.072", size: 100 },
        ]);
      }
      if (u.includes("/api/data")) {
        dataRequests.push(u);
        if (u.includes(".072")) {
          return makeResponse(makeGridPayload(550));
        }
        return makeResponse({ error: "not found" }, 404);
      }
      return makeResponse({}, 404);
    };

    const layerId = "contour-beijing_mr-hgt-500";
    // Step 1: Load 72h (with raster shading + contour lines/labels) -> should render normally
    await loadWeatherField(map, "BEIJING_MR", "HGT", 500, 72, {
      id: layerId,
      name: "500hPa HGT",
      showFill: false,
      showLine: true,
      showLabels: true,
      showRaster: true,
      strictPeriod: true,
    }, win, false, 1);

    const { isobandSrcId, isobandLayerId, isolineSrcId, isolineLayerId, isolineLabelSrcId, isolineLabelLayerId } = getLayerDOMIds(layerId);
    const { rasterSrcId, rasterLayerId } = getRasterDOMIds(layerId);

    expect(map.getSource(isolineSrcId)._data.features.length).toBeGreaterThan(0);
    expect(map.getLayer(isolineLayerId).layout.visibility).toBe("visible");
    expect(map.getLayer(rasterLayerId)).toBeTruthy();
    expect(buildLegendItems(win).length).toBe(1);
    expect(getLayerById(layerId, win)?.gridData).toBeTruthy();
    expect(dataRequests.length).toBe(1);

    // Step 2: Step to 84h (catalog only has up to 072) -> must blank, NOT fall back to 072
    win.period = 84;
    win.loadSeq = 2;
    await loadWeatherField(map, "BEIJING_MR", "HGT", 500, 84, {
      id: layerId,
      name: "500hPa HGT",
      showFill: false,
      showLine: true,
      showLabels: true,
      showRaster: true,
      strictPeriod: true,
    }, win, true, 2);

    // Must not have fetched 072 again or fetched 084 after tree showed it missing
    expect(dataRequests.length).toBe(1);
    expect(map.getSource(isobandSrcId)._data.features.length).toBe(0);
    expect(map.getSource(isolineSrcId)._data.features.length).toBe(0);
    expect(map.getSource(isolineLabelSrcId)._data.features.length).toBe(0);
    expect(map.getLayer(isobandLayerId).layout.visibility).toBe("none");
    expect(map.getLayer(isolineLayerId).layout.visibility).toBe("none");
    expect(map.getLayer(isolineLabelLayerId).layout.visibility).toBe("none");
    expect(map.getLayer(rasterLayerId)).toBeNull();
    expect(map.getSource(rasterSrcId)).toBeNull();
    expect(buildLegendItems(win).length).toBe(0);

    const missingLayer = getLayerById(layerId, win);
    expect(missingLayer.gridData).toBeNull();
    expect(missingLayer.file).toBeNull();
    expect(missingLayer.period).toBe(84);
    expect(missingLayer.status).toBe("missing");
    expect(toastMessages.length).toBe(0);

    // Step 3: Step back to 72h -> restores cleanly
    win.period = 72;
    win.loadSeq = 3;
    await loadWeatherField(map, "BEIJING_MR", "HGT", 500, 72, {
      id: layerId,
      name: "500hPa HGT",
      showFill: false,
      showLine: true,
      showLabels: true,
      showRaster: true,
      strictPeriod: true,
    }, win, true, 3);

    expect(map.getSource(isolineSrcId)._data.features.length).toBeGreaterThan(0);
    expect(map.getLayer(isolineLayerId).layout.visibility).toBe("visible");
    expect(map.getLayer(rasterLayerId)).toBeTruthy();
    expect(buildLegendItems(win).length).toBe(1);
    expect(getLayerById(layerId, win)?.gridData).toBeTruthy();
    expect(getLayerById(layerId, win)?.period).toBe(72);
    expect(toastMessages.length).toBe(0);
  });

  it("split-model: blanks stale 72h visuals (contour + wind) when 84h returns HTTP 404 (e.g. via synthetic sampleTimes)", async () => {
    const map = createMockMap();
    const win = {
      id: "win-split-model-404",
      model: "GRAPES_3KM",
      level: 850,
      period: 72,
      forecastCycle: "2026121108",
      discretePeriods: [60, 72, 84, 96],
      allocMode: "model",
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(win);

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        return makeResponse([
          { name: "2026121108.060", size: 100 },
          { name: "2026121108.072", size: 100 },
        ]);
      }
      if (u.includes("/api/data")) {
        if (u.includes(".072")) {
          if (u.includes("WIND")) return makeResponse(makeWindGridPayload());
          return makeResponse(makeGridPayload(15));
        }
        return makeResponse({ error: "file not found" }, 404);
      }
      return makeResponse({}, 404);
    };

    const group = {
      id: "nwp-tmp-wind",
      name: "TMP + WIND",
      hasLevel: true,
      defaultLevel: 850,
      layers: [
        {
          id: "contour-grapes_3km-tmp-850",
          type: "contour",
          model: "GRAPES_3KM",
          element: "TMP",
          level: 850,
          render: { showFill: true, showLine: true, showLabels: true },
        },
        {
          id: "wind-grapes_3km-850",
          type: "wind",
          model: "GRAPES_3KM",
          element: "WIND",
          level: 850,
          render: { showWind: false, showBarbs: true },
        },
      ],
    };

    // Load 72h via loadPresetGroup (which caches effectiveSampleTimes including synthetic .084 on layer.sampleTimes!)
    await loadPresetGroup(map, group, 72, 850, win, false, 1, { strictPeriod: true });

    const { isobandSrcId, isolineSrcId } = getLayerDOMIds("contour-grapes_3km-tmp-850");
    expect(map.getSource(isobandSrcId)._data.features.length).toBeGreaterThan(0);
    expect(getLayerById("wind-grapes_3km-850", win)?.gridData).toBeTruthy();
    expect(buildLegendItems(win).length).toBe(1);

    // Step to 84h via loadPresetGroup: synthetic .084 triggers HTTP 404 -> catch branch must blank EVERYTHING cleanly
    win.period = 84;
    win.loadSeq = 2;
    await loadPresetGroup(map, group, 84, 850, win, true, 2, { strictPeriod: true });

    expect(map.getSource(isobandSrcId)._data.features.length).toBe(0);
    expect(map.getSource(isolineSrcId)._data.features.length).toBe(0);
    expect(win.windGridData).toBeNull();
    expect(buildLegendItems(win).length).toBe(0);
    expect(getLayerById("contour-grapes_3km-tmp-850", win)?.gridData).toBeNull();
    expect(getLayerById("contour-grapes_3km-tmp-850", win)?.status).toBe("missing");
    expect(getLayerById("wind-grapes_3km-850", win)?.gridData).toBeNull();
    expect(toastMessages.length).toBe(0);
  });

  it("split-step: blanks anchor window detected via tabsState.tabs autoAllocation='step' even without explicit strictPeriod option", async () => {
    const mapAnchor = createMockMap();
    const mapChild = createMockMap();
    const anchorWin = {
      id: "win-step-anchor",
      model: "BEIJING_MR",
      level: 500,
      period: 72,
      forecastCycle: "2026121108",
      allocMode: null, // Anchor window keeps allocMode: null; tab owns autoAllocation: "step"
      loadSeq: 1,
      layers: [],
    };
    const childWin = {
      id: "win-step-child",
      model: "BEIJING_MR",
      level: 500,
      period: 84,
      forecastCycle: "2026121108",
      allocMode: "step",
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(anchorWin, childWin);

    tabsState.tabs = [
      {
        id: "tab-step-test",
        autoAllocation: "step",
        windows: [anchorWin, childWin],
      },
    ];

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        return makeResponse([
          { name: "2026121108.060", size: 100 },
          { name: "2026121108.072", size: 100 },
        ]);
      }
      if (u.includes("/api/data") && u.includes(".072")) {
        return makeResponse(makeGridPayload(540));
      }
      return makeResponse({ error: "not found" }, 404);
    };

    const layerId = "contour-beijing_mr-hgt-500";
    // Anchor at 72h renders; child at 84h stays blank
    await loadWeatherField(mapAnchor, "BEIJING_MR", "HGT", 500, 72, { id: layerId, showFill: true, showLine: true, policy: "nearest" }, anchorWin, false, 1);
    await loadWeatherField(mapChild, "BEIJING_MR", "HGT", 500, 84, { id: layerId, showFill: true, showLine: true, policy: "nearest" }, childWin, false, 1);

    const { isobandSrcId } = getLayerDOMIds(layerId);
    expect(mapAnchor.getSource(isobandSrcId)._data.features.length).toBeGreaterThan(0);
    expect(mapChild.getSource(isobandSrcId)).toBeNull();
    expect(buildLegendItems(childWin).length).toBe(0);
    // Fresh child window with missing 84h still records status="missing" so WindowPanel shows the "No Data" indicator
    const childMissing = getLayerById(layerId, childWin);
    expect(childMissing).toBeTruthy();
    expect(childMissing.status).toBe("missing");
    expect(childMissing.gridData).toBeNull();
    expect(childMissing.period).toBe(84);

    // Now anchor steps from 72h to 84h (even with policy: "nearest" and without explicit strictPeriod) -> must blank!
    anchorWin.period = 84;
    anchorWin.loadSeq = 2;
    await loadWeatherField(mapAnchor, "BEIJING_MR", "HGT", 500, 84, { id: layerId, showFill: true, showLine: true, policy: "nearest" }, anchorWin, true, 2);

    expect(mapAnchor.getSource(isobandSrcId)._data.features.length).toBe(0);
    expect(buildLegendItems(anchorWin).length).toBe(0);
    expect(getLayerById(layerId, anchorWin)?.gridData).toBeNull();
    expect(toastMessages.length).toBe(0);
  });

  it("stale loadSeq guard: a superseded 84h failure does not clear active 72h visuals", async () => {
    const map = createMockMap();
    const win = {
      id: "win-split-stale-seq",
      model: "BEIJING_MR",
      level: 500,
      period: 72,
      forecastCycle: "2026121108",
      allocMode: "model",
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(win);

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        return makeResponse([
          { name: "2026121108.072", size: 100 },
        ]);
      }
      if (u.includes("/api/data") && u.includes(".072")) {
        return makeResponse(makeGridPayload(560));
      }
      return makeResponse({ error: "not found" }, 404);
    };

    const layerId = "contour-beijing_mr-hgt-500";
    await loadWeatherField(map, "BEIJING_MR", "HGT", 500, 72, { id: layerId, showFill: true, showLine: true, strictPeriod: true }, win, false, 1);

    const { isobandSrcId } = getLayerDOMIds(layerId);
    expect(map.getSource(isobandSrcId)._data.features.length).toBeGreaterThan(0);
    expect(buildLegendItems(win).length).toBe(1);

    // Simulate superseded 84h call (expectedSeq = 2 while win.loadSeq has moved on to 3)
    win.loadSeq = 3;
    await loadWeatherField(map, "BEIJING_MR", "HGT", 500, 84, { id: layerId, showFill: true, showLine: true, strictPeriod: true }, win, true, 2);

    // Active 72h visuals must remain untouched!
    expect(map.getSource(isobandSrcId)._data.features.length).toBeGreaterThan(0);
    expect(getLayerById(layerId, win)?.gridData).toBeTruthy();
    expect(buildLegendItems(win).length).toBe(1);
  });

  it("non-split single window preserves nearest-lead fallback behavior", async () => {
    const map = createMockMap();
    const win = {
      id: "win-single-fallback",
      model: "BEIJING_MR",
      level: 500,
      period: 75,
      forecastCycle: "2026121108",
      allocMode: null,
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(win);

    tabsState.tabs = [
      {
        id: "tab-single",
        autoAllocation: null,
        windows: [win],
      },
    ];

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        return makeResponse([
          { name: "2026121108.072", size: 100 },
        ]);
      }
      if (u.includes("/api/data") && u.includes(".072")) {
        return makeResponse(makeGridPayload(560));
      }
      return makeResponse({ error: "not found" }, 404);
    };

    const layerId = "contour-beijing_mr-hgt-500";
    // Non-split 75h falls back to nearest 72h (diff 3 <= 6)
    await loadWeatherField(map, "BEIJING_MR", "HGT", 500, 75, { id: layerId, showFill: true, showLine: true }, win, false, 1);

    const { isobandSrcId } = getLayerDOMIds(layerId);
    expect(map.getSource(isobandSrcId)._data.features.length).toBeGreaterThan(0);
    expect(getLayerById(layerId, win)?.file).toBe("2026121108.072");
  });

  it("distinguishes 0mm Rain12 data (valid, legend visible, not missing) from missing +84h data (status='missing', no legend)", async () => {
    const mapDry = createMockMap();
    const mapMissing = createMockMap();
    const dryWin = {
      id: "win-rain12-zero",
      model: "ECMWF_HR",
      level: null,
      period: 84,
      forecastCycle: "2026121108",
      allocMode: "model",
      loadSeq: 1,
      layers: [],
    };
    const missingWin = {
      id: "win-rain12-missing",
      model: "BEIJING_MR",
      level: null,
      period: 84,
      forecastCycle: "2026121108",
      allocMode: "model",
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(dryWin, missingWin);

    const zeroRainGrid = {
      type: "grid",
      header: {
        start_lon: 100,
        end_lon: 127,
        start_lat: 20,
        end_lat: 47,
        dx: 3,
        dy: 3,
        n_lon: 10,
        n_lat: 10,
      },
      values: Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => 0)),
      stats: { min: 0, max: 0 },
    };

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        if (u.includes("ECMWF_HR")) {
          return makeResponse([
            { name: "2026121108.072", size: 100 },
            { name: "2026121108.084", size: 100 },
          ]);
        }
        return makeResponse([
          { name: "2026121108.072", size: 100 },
        ]);
      }
      if (u.includes("/api/data") && u.includes("ECMWF_HR") && u.includes(".084")) {
        return makeResponse(zeroRainGrid);
      }
      return makeResponse({ error: "not found" }, 404);
    };

    await loadWeatherField(mapDry, "ECMWF_HR", "RAIN12", null, 84, {
      id: "contour-ecmwf_hr-rain12",
      name: "ECMWF_HR Rain12",
      showFill: true,
      showLine: false,
      strictPeriod: true,
    }, dryWin, false, 1);

    await loadWeatherField(mapMissing, "BEIJING_MR", "RAIN12", null, 84, {
      id: "contour-beijing_mr-rain12",
      name: "BEIJING_MR Rain12",
      showFill: true,
      showLine: false,
      strictPeriod: true,
    }, missingWin, false, 1);

    const dryLayer = getLayerById("contour-ecmwf_hr-rain12", dryWin);
    expect(dryLayer).toBeTruthy();
    expect(dryLayer.status).not.toBe("missing");
    expect(dryLayer.gridData).toBeTruthy();
    expect(buildLegendItems(dryWin).length).toBe(1);

    const missingLayer = getLayerById("contour-beijing_mr-rain12", missingWin);
    expect(missingLayer).toBeTruthy();
    expect(missingLayer.status).toBe("missing");
    expect(missingLayer.gridData).toBeNull();
    expect(buildLegendItems(missingWin).length).toBe(0);
  });

  it("App.svelte, presetLoader.js, WindowPanel.svelte, and LayerRow.svelte wire strictPeriod and No Data indicator", () => {
    const appSrc = fs.readFileSync(path.resolve(import.meta.dir, "../src/App.svelte"), "utf8");
    const presetSrc = fs.readFileSync(path.resolve(import.meta.dir, "../src/services/presetLoader.js"), "utf8");
    const windowPanelSrc = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/WindowPanel.svelte"), "utf8");
    const layerRowSrc = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/LayerRow.svelte"), "utf8");

    expect(appSrc).toContain("{ strictPeriod: true }");
    expect(appSrc).toContain('activeTab?.autoAllocation === "model" || activeTab?.autoAllocation === "step"');
    expect(presetSrc).toContain("const strictPeriod = Boolean(options?.strictPeriod);");
    expect(presetSrc).toContain("strictPeriod,");
    expect(windowPanelSrc).toContain('from "../lib/stores/layers.svelte.js"');
    expect(windowPanelSrc).toContain("no-data-overlay");
    expect(windowPanelSrc).toContain('l.status === "missing"');
    expect(layerRowSrc).toContain('layer.status === "missing"');
    expect(layerRowSrc).toContain("status-missing");
  });
});
