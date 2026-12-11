// overlay_load_mode.test.js
// Tests Replace vs Overlay dataset load mode toggle in status-bar-center,
// overlay preset merging, finer-cadence timeline adoption, and graceful
// multi-cadence hold behavior (e.g. Surface keeping 08:00 when Cloud steps 08:00 -> 08:15 with no errors).
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { createInitialAppState } from "../src/lib/stores/appCore.js";
import { translateUI } from "../src/lib/stores/i18nCore.js";
import { estimateCadenceMinutes } from "../src/ui/timeline/timelineMath.js";
import { mergePresetGroups, applyOverlayPresetToWindow } from "../src/lib/services/appWorkflow.js";
import { loadPresetGroup } from "../src/services/presetLoader.js";
import { handleRemoveAction } from "../src/ui/layers/actionsDispatcher.js";
import { getPrefetchTargets, cancelScheduledPrefetch } from "../src/services/prefetchService.js";
import { getLayersForWindow, getLayerById, clearLayersForWindow } from "../src/ui/layers/layerStore.js";
import { clearDataCache } from "../src/api/apiClient.js";
import { createMockMap } from "./helpers/mockMap.js";
import { uiState } from "../src/lib/stores/uiCore.js";

const SRC_DIR = path.resolve(import.meta.dir, "../src");
const readSrc = (rel) => fs.readFileSync(path.join(SRC_DIR, rel), "utf8");

const SURFACE_GROUP = {
  id: "composite-surface",
  name: "Surface Synoptic (Plots + SLP Isobars)",
  name_en: "Surface Synoptic (Plots + SLP Isobars)",
  name_zh: "地面综合天气形势 (站点填图与气压线)",
  category: "Surface Observations",
  isObservation: true,
  hasLevel: false,
  defaultLevel: null,
  layers: [
    {
      id: "surface-obs",
      type: "station",
      model: "SURFACE",
      element: "PLOT_GLOBAL_3H",
      path: "SURFACE/PLOT_GLOBAL_3H",
    },
    {
      id: "contour-surface-slp",
      type: "contour",
      model: "SURFACE",
      element: "SLP",
      derivedFrom: "surface-obs",
      render: { showFill: false, showLine: true, lineColor: "#58a6ff" },
    },
  ],
};

const CLOUD_GROUP = {
  id: "preset-fy4b_china_grouped",
  name: "FY-4B CHINA Multi-Channel (15 Channels)",
  name_en: "FY-4B CHINA Multi-Channel (15 Channels)",
  name_zh: "FY-4B 中国区多通道云图",
  category: "Satellite Remote Sensing",
  isObservation: true,
  hasLevel: true,
  defaultLevel: 12,
  levels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  layers: [
    {
      id: "layer-fy4b_china_grouped",
      name: "FY-4B CHINA (15 Channels)",
      type: "contour",
      model: "SATELLITE",
      element: "FY4B/L1/CHINA",
      path: "SATELLITE/FY4B/L1/CHINA",
      level: 12,
      render: {
        colormap: "IR_TEMP",
        showRaster: true,
        showFill: false,
        showLine: false,
      },
    },
  ],
};

const NWP_500_GROUP = {
  id: "composite-500hpa",
  name: "500hPa Composite",
  isObservation: false,
  hasLevel: true,
  defaultLevel: 500,
  layers: [
    {
      id: "hgt",
      type: "contour",
      model: "ECMWF_HR",
      element: "HGT",
      path: "ECMWF_HR/HGT/500",
      level: 500,
      render: { showFill: false, showLine: true },
    },
  ],
};

const SURFACE_FILES = [
  "20261016020000.000",
  "20261016050000.000",
  "20261016080000.000",
  "20261016110000.000",
];

const CLOUD_FILES = [
  "C012_20261016073000_FY4B.AWX",
  "C012_20261016074500_FY4B.AWX",
  "C012_20261016080000_FY4B.AWX",
  "C012_20261016081500_FY4B.AWX",
  "C012_20261016083000_FY4B.AWX",
  "C012_20261016084500_FY4B.AWX",
  "C012_20261016090000_FY4B.AWX",
  "C012_20261016110000_FY4B.AWX",
];

const MOCK_STATIONS = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", geometry: { type: "Point", coordinates: [116.4, 39.9] }, properties: { station_id: "54511", slp: 1016.2, temperature: 15.0 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [121.4, 31.2] }, properties: { station_id: "58362", slp: 1018.4, temperature: 19.2 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [113.3, 23.1] }, properties: { station_id: "59287", slp: 1012.1, temperature: 25.4 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [104.0, 30.6] }, properties: { station_id: "56294", slp: 1015.0, temperature: 17.8 } },
  ],
};

const MOCK_GRID = {
  header: { start_lon: 70, end_lon: 130, start_lat: 15, end_lat: 55, n_lon: 6, n_lat: 5, d_lon: 12, d_lat: 10 },
  values: Array.from({ length: 30 }, (_, i) => 240 + (i % 6) * 5 + Math.floor(i / 6) * 3),
  stats: { min: 240, max: 280 },
};

describe("Dataset Replace / Overlay Load Mode", () => {
  describe("State, StatusBar UI, Theme & i18n Specifications", () => {
    it("defaults overlayMode to false (replace mode) in appCore", () => {
      const state = createInitialAppState();
      expect(state.overlayMode).toBe(false);
    });

    it("renders #btn-toggle-load-mode inside .status-bar-center with switch semantics", () => {
      const sbSrc = readSrc("components/StatusBar.svelte");
      const centerStart = sbSrc.indexOf('class="status-bar-center"');
      const rightStart = sbSrc.indexOf('class="status-bar-right"');
      const toggleIdx = sbSrc.indexOf('id="btn-toggle-load-mode"');
      expect(centerStart).toBeGreaterThan(-1);
      expect(rightStart).toBeGreaterThan(centerStart);
      expect(toggleIdx).toBeGreaterThan(centerStart);
      expect(toggleIdx).toBeLessThan(rightStart);
      expect(sbSrc).toContain('role="switch"');
      expect(sbSrc).toContain("aria-checked={app.overlayMode}");
      expect(sbSrc).toContain('data-load-mode={app.overlayMode ? "overlay" : "replace"}');
    });

    it("provides Light, Dark, and Brutalism theme styling for .btn-toggle-load-mode", () => {
      const tokensCss = readSrc("styles/tokens.css");
      const polishCss = readSrc("styles/polish.css");
      expect(tokensCss).toMatch(/\[data-theme="light"\][^{]*\.btn-toggle-load-mode/);
      expect(tokensCss).toMatch(/\[data-theme="light"\][^{]*\.btn-toggle-load-mode\.active/);
      expect(polishCss).toContain(".btn-toggle-load-mode");
      expect(polishCss).toMatch(/\[data-theme="brutalism"\][^{]*\.btn-toggle-load-mode\.active/);
    });

    it("provides English and Chinese translations for Replace/Overlay toggle", () => {
      expect(translateUI("status.loadMode", "en")).toBe("Load");
      expect(translateUI("status.loadModeReplace", "en")).toBe("Replace");
      expect(translateUI("status.loadModeOverlay", "en")).toBe("Overlay");
      expect(translateUI("status.loadMode", "zh")).toBe("加载");
      expect(translateUI("status.loadModeReplace", "zh")).toBe("替换");
      expect(translateUI("status.loadModeOverlay", "zh")).toBe("叠加");
    });
  });

  describe("Cadence Estimation & Preset Group Merging", () => {
    it("estimates native observation cadence accurately for 15m satellite, 3h surface, and 12h upper-air", () => {
      expect(estimateCadenceMinutes(CLOUD_FILES, "SATELLITE/FY4B/L1/CHINA")).toBe(15);
      expect(estimateCadenceMinutes(SURFACE_FILES, "SURFACE/PLOT_GLOBAL_3H")).toBe(180);
      expect(estimateCadenceMinutes(["20261016080000.000", "20261016200000.000"], "UPPER_AIR/PLOT/500")).toBe(720);
      expect(estimateCadenceMinutes([], "SWAN_PRODUCT/CR")).toBe(6);
      expect(estimateCadenceMinutes([], "SATELLITE/FY4B/L1/CHINA")).toBe(15);
    });

    it("merges Cloud into Surface without losing Surface layers or sampleTimes", () => {
      const existing = JSON.parse(JSON.stringify(SURFACE_GROUP));
      existing.layers[0].sampleTimes = [...SURFACE_FILES];

      const { mergedGroup, addedLayers } = mergePresetGroups(existing, CLOUD_GROUP, 12);
      expect(mergedGroup.isOverlay).toBe(true);
      expect(mergedGroup.overlaidGroupIds).toEqual(["composite-surface", "preset-fy4b_china_grouped"]);
      expect(mergedGroup.layers.map((l) => l.id)).toEqual([
        "surface-obs",
        "contour-surface-slp",
        "layer-fy4b_china_grouped",
      ]);
      expect(mergedGroup.layers[0].sampleTimes).toEqual(SURFACE_FILES);
      expect(mergedGroup.layers[0].policy).toBe("hold");
      expect(mergedGroup.layers[2].policy).toBe("hold");
      expect(mergedGroup.layers[2].level).toBe(12);
      expect(mergedGroup.hasLevel).toBe(true);
      expect(mergedGroup.levels).toEqual(CLOUD_GROUP.levels);
      expect(addedLayers).toHaveLength(1);
      expect(addedLayers[0].id).toBe("layer-fy4b_china_grouped");
    });

    it("preserves Cloud's levels and timeline when overlaying Surface onto Cloud", () => {
      const win = {
        id: "win-cloud-first",
        activeGroup: JSON.parse(JSON.stringify(CLOUD_GROUP)),
        isObservation: true,
        level: 12,
        stepLength: 0.25,
        obsTime: "C012_20261016081500_FY4B.AWX",
        wallClockCursor: Date.UTC(2026, 9, 16, 8, 15, 0),
        _obsTimeline: { path: "SATELLITE/FY4B/L1/CHINA", files: CLOUD_FILES, file: "C012_20261016081500_FY4B.AWX", stepLength: 0.25 },
        _obsTimelinePath: "SATELLITE/FY4B/L1/CHINA",
      };

      const res = applyOverlayPresetToWindow(win, SURFACE_GROUP, null);
      expect(res.mergedGroup.isOverlay).toBe(true);
      expect(res.mergedGroup.hasLevel).toBe(true);
      expect(res.mergedGroup.levels).toEqual(CLOUD_GROUP.levels);
      expect(win.level).toBe(12);
      expect(win.stepLength).toBe(0.25);
      expect(win.obsTime).toBe("C012_20261016081500_FY4B.AWX");
      expect(win._obsTimelinePath).toBe("SATELLITE/FY4B/L1/CHINA");
    });

    it("deduplicates layers when re-overlaying an already overlaid preset", () => {
      const { mergedGroup: first } = mergePresetGroups(SURFACE_GROUP, CLOUD_GROUP, 12);
      const { mergedGroup: second } = mergePresetGroups(first, CLOUD_GROUP, 13);
      expect(second.layers.filter((l) => l.id === "layer-fy4b_china_grouped")).toHaveLength(1);
      expect(second.layers.find((l) => l.id === "layer-fy4b_china_grouped").level).toBe(13);
      expect(second.overlaidGroupIds).toEqual(["composite-surface", "preset-fy4b_china_grouped"]);
    });
  });

  describe("End-to-End Overlay Load & Multi-Cadence Time Stepping", () => {
    let origFetch;
    let stationRequests;
    let gridRequests;
    let prevToasts;
    let activeTestWins;

    function createHeadlessMockMap() {
      const m = createMockMap();
      m.getContainer = () => null;
      return m;
    }

    beforeEach(() => {
      clearDataCache();
      origFetch = globalThis.fetch;
      stationRequests = [];
      gridRequests = [];
      activeTestWins = [];
      prevToasts = uiState.toasts ? [...uiState.toasts] : [];
      uiState.toasts = [];

      globalThis.fetch = async (url) => {
        const u = new URL(String(url), "http://localhost");
        const p = u.searchParams.get("path") || "";
        const f = u.searchParams.get("file") || "";

        if (u.pathname === "/api/catalog/tree") {
          if (p.includes("SURFACE/PLOT_GLOBAL_3H")) {
            return new Response(JSON.stringify(SURFACE_FILES.map((name) => ({ name, size: 1200 }))), { status: 200 });
          }
          if (p.includes("SATELLITE/FY4B/L1/CHINA")) {
            return new Response(JSON.stringify(CLOUD_FILES.map((name) => ({ name, size: 5000 }))), { status: 200 });
          }
          if (p.includes("ECMWF_HR/HGT")) {
            return new Response(JSON.stringify([{ name: "26101608.000", size: 4000 }, { name: "26101608.024", size: 4000 }]), { status: 200 });
          }
          return new Response(JSON.stringify([]), { status: 200 });
        }

        if (u.pathname === "/api/catalog/latest") {
          return new Response(JSON.stringify({ latest: "26101608.024" }), { status: 200 });
        }

        if (u.pathname === "/api/data/station") {
          stationRequests.push({ path: p, file: f });
          if (p.includes("SURFACE/PLOT_GLOBAL_3H") && SURFACE_FILES.includes(f)) {
            return new Response(JSON.stringify(MOCK_STATIONS), { status: 200 });
          }
          return new Response(JSON.stringify({ error: `Not found: ${p}/${f}` }), { status: 404 });
        }

        if (u.pathname === "/api/data/grid") {
          gridRequests.push({ path: p, file: f });
          if (p.includes("SATELLITE/FY4B/L1/CHINA") && CLOUD_FILES.includes(f)) {
            return new Response(JSON.stringify(MOCK_GRID), { status: 200 });
          }
          if (p.includes("ECMWF_HR/HGT")) {
            return new Response(JSON.stringify(MOCK_GRID), { status: 200 });
          }
          return new Response(JSON.stringify({ error: `Not found: ${p}/${f}` }), { status: 404 });
        }

        return new Response(JSON.stringify({}), { status: 200 });
      };
    });

    afterEach(() => {
      for (const w of activeTestWins) {
        cancelScheduledPrefetch(w);
        clearLayersForWindow(w.id);
      }
      globalThis.fetch = origFetch;
      uiState.toasts = prevToasts;
      clearDataCache();
    });

    it("Replace mode replaces Surface when loading Cloud into the same window", async () => {
      const map = createHeadlessMockMap();
      const winId = "win-replace-test";
      clearLayersForWindow(winId);
      const win = {
        id: winId,
        winIdx: 0,
        isObservation: true,
        level: null,
        obsTime: "20261016080000.000",
        wallClockCursor: Date.UTC(2026, 9, 16, 8, 0, 0),
        stepLength: 3,
        activeGroup: JSON.parse(JSON.stringify(SURFACE_GROUP)),
      };
      activeTestWins.push(win);

      win.loadSeq = 1;
      await loadPresetGroup(map, win.activeGroup, 24, null, win, false, 1);
      expect(getLayerById("surface-obs", win)).toBeTruthy();

      // Replace with Cloud
      win.activeGroup = JSON.parse(JSON.stringify(CLOUD_GROUP));
      win.level = 12;
      win.obsTime = null;
      win._obsTimeline = null;
      win._obsTimelinePath = null;
      win.loadSeq = 2;
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, false, 2);

      expect(getLayerById("surface-obs", win)).toBeNull();
      expect(getLayerById("layer-fy4b_china_grouped", win)).toBeTruthy();
    });

    it("Overlay mode keeps Surface at 08:00 when Cloud steps from 08:00 to 08:15 with zero errors", async () => {
      const map = createHeadlessMockMap();
      const winId = "win-overlay-surface-cloud";
      clearLayersForWindow(winId);

      // 1. Load Surface at 08:00
      const win = {
        id: winId,
        winIdx: 0,
        isObservation: true,
        level: null,
        obsTime: "20261016080000.000",
        wallClockCursor: Date.UTC(2026, 9, 16, 8, 0, 0),
        stepLength: 3,
        activeGroup: JSON.parse(JSON.stringify(SURFACE_GROUP)),
        _obsTimeline: { path: "SURFACE/PLOT_GLOBAL_3H", files: SURFACE_FILES, file: "20261016080000.000", stepLength: 3 },
        _obsTimelinePath: "SURFACE/PLOT_GLOBAL_3H",
      };
      activeTestWins.push(win);

      win.loadSeq = 1;
      await loadPresetGroup(map, win.activeGroup, 24, null, win, false, 1);
      expect(getLayerById("surface-obs", win)?.file).toBe("20261016080000.000");
      expect(getLayerById("contour-surface-slp", win)).toBeTruthy();
      expect(stationRequests).toHaveLength(1);
      expect(stationRequests[0].file).toBe("20261016080000.000");

      // 2. Overlay Cloud onto the same window
      const { mergedGroup, addedLayers } = applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);
      win.stepLength = 0.25;
      win.loadSeq = 2;
      await loadPresetGroup(map, mergedGroup, 24, 12, win, false, 2, {
        overlay: true,
        overlayLayers: addedLayers,
      });

      // Both Surface and Cloud exist in the window
      expect(getLayerById("surface-obs", win)).toBeTruthy();
      expect(getLayerById("contour-surface-slp", win)).toBeTruthy();
      expect(getLayerById("layer-fy4b_china_grouped", win)).toBeTruthy();
      // Cloud (15min) took over the finer-cadence timeline and aligned to 08:00
      expect(win._obsTimelinePath).toBe("SATELLITE/FY4B/L1/CHINA");
      expect(win.obsTime).toBe("C012_20261016080000_FY4B.AWX");
      expect(getLayerById("layer-fy4b_china_grouped", win)?.file).toBe("C012_20261016080000_FY4B.AWX");
      expect(uiState.toasts.filter((t) => t.type === "error")).toHaveLength(0);

      // 3. Step timeline from 08:00 -> 08:15 (Surface has NO 08:15 file!)
      const stationCountBeforeStep = stationRequests.length;
      win.obsTime = "C012_20261016081500_FY4B.AWX";
      win.wallClockCursor = Date.UTC(2026, 9, 16, 8, 15, 0);
      win.loadSeq = 3;
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, true, 3);

      // Cloud moved to 08:15
      expect(getLayerById("layer-fy4b_china_grouped", win)?.file).toBe("C012_20261016081500_FY4B.AWX");
      // Surface kept 08:00 with ZERO redundant station fetches and ZERO errors!
      expect(getLayerById("surface-obs", win)?.file).toBe("20261016080000.000");
      expect(stationRequests.length).toBe(stationCountBeforeStep);
      expect(uiState.toasts.filter((t) => t.type === "error")).toHaveLength(0);

      // 4. Step timeline to 08:30 -> Surface still keeps 08:00 cleanly
      win.obsTime = "C012_20261016083000_FY4B.AWX";
      win.wallClockCursor = Date.UTC(2026, 9, 16, 8, 30, 0);
      win.loadSeq = 4;
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, true, 4);
      expect(getLayerById("layer-fy4b_china_grouped", win)?.file).toBe("C012_20261016083000_FY4B.AWX");
      expect(getLayerById("surface-obs", win)?.file).toBe("20261016080000.000");
      expect(stationRequests.length).toBe(stationCountBeforeStep);
      expect(uiState.toasts.filter((t) => t.type === "error")).toHaveLength(0);

      // 5. Step timeline to 11:00 -> Surface advances to 11:00 AND Cloud advances to 11:00
      win.obsTime = "C012_20261016110000_FY4B.AWX";
      win.wallClockCursor = Date.UTC(2026, 9, 16, 11, 0, 0);
      win.loadSeq = 5;
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, true, 5);
      expect(getLayerById("layer-fy4b_china_grouped", win)?.file).toBe("C012_20261016110000_FY4B.AWX");
      expect(getLayerById("surface-obs", win)?.file).toBe("20261016110000.000");
      expect(stationRequests.at(-1).file).toBe("20261016110000.000");
      expect(uiState.toasts.filter((t) => t.type === "error")).toHaveLength(0);
    });

    it("Overlay mode (Cloud first at 08:15 -> overlay Surface) keeps Cloud timeline and loads Surface at 08:00", async () => {
      const map = createHeadlessMockMap();
      const winId = "win-overlay-cloud-first";
      clearLayersForWindow(winId);

      const win = {
        id: winId,
        winIdx: 0,
        isObservation: true,
        level: 12,
        obsTime: "C012_20261016081500_FY4B.AWX",
        wallClockCursor: Date.UTC(2026, 9, 16, 8, 15, 0),
        stepLength: 0.25,
        activeGroup: JSON.parse(JSON.stringify(CLOUD_GROUP)),
        _obsTimeline: { path: "SATELLITE/FY4B/L1/CHINA", files: CLOUD_FILES, file: "C012_20261016081500_FY4B.AWX", stepLength: 0.25 },
        _obsTimelinePath: "SATELLITE/FY4B/L1/CHINA",
      };
      activeTestWins.push(win);

      win.loadSeq = 1;
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, false, 1);
      expect(getLayerById("layer-fy4b_china_grouped", win)?.file).toBe("C012_20261016081500_FY4B.AWX");

      // Overlay Surface onto Cloud at 08:15
      const { mergedGroup, addedLayers } = applyOverlayPresetToWindow(win, SURFACE_GROUP, null);
      win.loadSeq = 2;
      await loadPresetGroup(map, mergedGroup, 24, 12, win, false, 2, {
        overlay: true,
        overlayLayers: addedLayers,
      });

      // Cloud timeline & 08:15 cursor are preserved; Surface holds 08:00 with no errors
      expect(win._obsTimelinePath).toBe("SATELLITE/FY4B/L1/CHINA");
      expect(win.obsTime).toBe("C012_20261016081500_FY4B.AWX");
      expect(getLayerById("surface-obs", win)?.file).toBe("20261016080000.000");
      expect(getLayerById("layer-fy4b_china_grouped", win)?.file).toBe("C012_20261016081500_FY4B.AWX");
      expect(uiState.toasts.filter((t) => t.type === "error")).toHaveLength(0);
    });

    it("suppresses error toast and preserves existing 08:00 layer if an overlaid time-step fetch returns 404", async () => {
      const map = createHeadlessMockMap();
      const winId = "win-overlay-404-safe";
      clearLayersForWindow(winId);

      const win = {
        id: winId,
        winIdx: 0,
        isObservation: true,
        level: null,
        obsTime: "20261016080000.000",
        wallClockCursor: Date.UTC(2026, 9, 16, 8, 0, 0),
        stepLength: 3,
        activeGroup: JSON.parse(JSON.stringify(SURFACE_GROUP)),
        _obsTimeline: { path: "SURFACE/PLOT_GLOBAL_3H", files: SURFACE_FILES, file: "20261016080000.000", stepLength: 3 },
        _obsTimelinePath: "SURFACE/PLOT_GLOBAL_3H",
      };
      activeTestWins.push(win);

      win.loadSeq = 1;
      await loadPresetGroup(map, win.activeGroup, 24, null, win, false, 1);
      const { mergedGroup, addedLayers } = applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);
      win.loadSeq = 2;
      await loadPresetGroup(map, mergedGroup, 24, 12, win, false, 2, { overlay: true, overlayLayers: addedLayers });

      // Simulate server suddenly 404-ing on 11:00 surface file even though tree listed it
      const baseFetch = globalThis.fetch;
      let sawBadSurfaceLevel = false;
      globalThis.fetch = async (url) => {
        if (String(url).includes("/api/data/station") && String(url).includes("SURFACE")) {
          if (String(url).includes("level=12")) sawBadSurfaceLevel = true;
          if (String(url).includes("20261016110000.000")) {
            return new Response(JSON.stringify({ error: "missing" }), { status: 404 });
          }
        }
        return baseFetch(url);
      };

      win.obsTime = "C012_20261016110000_FY4B.AWX";
      win.wallClockCursor = Date.UTC(2026, 9, 16, 11, 0, 0);
      win.loadSeq = 3;
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, true, 3);

      // Surface request did NOT leak Cloud's channel level=12
      expect(sawBadSurfaceLevel).toBe(false);
      // Surface keeps previous 08:00 data and NO error toast was shown
      expect(getLayerById("surface-obs", win)?.file).toBe("20261016080000.000");
      expect(getLayerById("surface-obs", win)?.stationsGeoJSON?.features?.length).toBe(4);
      expect(uiState.toasts.filter((t) => t.type === "error")).toHaveLength(0);
    });

    it("allows overlaying NWP (500hPa ECMWF) onto an Observation (Surface) window", async () => {
      const map = createHeadlessMockMap();
      const winId = "win-overlay-obs-nwp";
      clearLayersForWindow(winId);

      const win = {
        id: winId,
        winIdx: 0,
        isObservation: true,
        level: null,
        obsTime: "20261016080000.000",
        wallClockCursor: Date.UTC(2026, 9, 16, 8, 0, 0),
        stepLength: 3,
        activeGroup: JSON.parse(JSON.stringify(SURFACE_GROUP)),
        _obsTimeline: { path: "SURFACE/PLOT_GLOBAL_3H", files: SURFACE_FILES, file: "20261016080000.000", stepLength: 3 },
        _obsTimelinePath: "SURFACE/PLOT_GLOBAL_3H",
      };
      activeTestWins.push(win);

      win.loadSeq = 1;
      await loadPresetGroup(map, win.activeGroup, 24, null, win, false, 1);
      const { mergedGroup, addedLayers } = applyOverlayPresetToWindow(win, NWP_500_GROUP, 500);
      win.loadSeq = 2;
      await loadPresetGroup(map, mergedGroup, 24, 500, win, false, 2, { overlay: true, overlayLayers: addedLayers });

      expect(getLayerById("surface-obs", win)).toBeTruthy();
      expect(getLayerById("hgt", win)).toBeTruthy();
      expect(getLayerById("hgt", win)?.model).toBe("ECMWF_HR");
      expect(uiState.toasts.filter((t) => t.type === "error")).toHaveLength(0);
    });

    it("removes an overlaid layer from activeGroup.layers on ✕ remove so time steps do not resurrect it", async () => {
      const map = createHeadlessMockMap();
      const winId = "win-overlay-remove";
      clearLayersForWindow(winId);

      const win = {
        id: winId,
        winIdx: 0,
        isObservation: true,
        level: null,
        obsTime: "20261016080000.000",
        wallClockCursor: Date.UTC(2026, 9, 16, 8, 0, 0),
        stepLength: 3,
        activeGroup: JSON.parse(JSON.stringify(SURFACE_GROUP)),
        _obsTimeline: { path: "SURFACE/PLOT_GLOBAL_3H", files: SURFACE_FILES, file: "20261016080000.000", stepLength: 3 },
        _obsTimelinePath: "SURFACE/PLOT_GLOBAL_3H",
      };
      activeTestWins.push(win);

      win.loadSeq = 1;
      await loadPresetGroup(map, win.activeGroup, 24, null, win, false, 1);
      const { mergedGroup, addedLayers } = applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);
      win.loadSeq = 2;
      await loadPresetGroup(map, mergedGroup, 24, 12, win, false, 2, { overlay: true, overlayLayers: addedLayers });

      const cloudLayer = getLayerById("layer-fy4b_china_grouped", win);
      expect(cloudLayer).toBeTruthy();
      handleRemoveAction(map, cloudLayer.id, cloudLayer, win);
      expect(win.activeGroup.layers.some((l) => l.id === "layer-fy4b_china_grouped")).toBe(false);
    });

    it("prefetch does not issue mismatched satellite filenames against SURFACE station paths in overlay mode", () => {
      const { mergedGroup } = mergePresetGroups(SURFACE_GROUP, CLOUD_GROUP, 12);
      mergedGroup.layers[0].sampleTimes = [...SURFACE_FILES];
      mergedGroup.layers[0].file = "20261016080000.000";

      const win = {
        id: "win-overlay-prefetch",
        isObservation: true,
        level: 12,
        obsTime: "C012_20261016080000_FY4B.AWX",
        activeGroup: mergedGroup,
      };
      const targets = getPrefetchTargets(win, {
        timelineSteps: {
          mode: "obs",
          obsFiles: {
            prev: "C012_20261016074500_FY4B.AWX",
            current: "C012_20261016080000_FY4B.AWX",
            next: "C012_20261016081500_FY4B.AWX",
          },
        },
      });
      const surfaceNextItems = (targets.right?.items || []).filter((it) => it.type === "station");
      // 08:15 resolves to 08:00 which is already loaded on surface -> no spurious prefetch!
      expect(surfaceNextItems).toHaveLength(0);
      // 07:45 resolves to 05:00 (valid surface filename, never C012_...)
      const surfacePrevItems = (targets.left?.items || []).filter((it) => it.type === "station");
      for (const it of surfacePrevItems) {
        expect(it.file).toBe("20261016050000.000");
        expect(it.file).not.toContain("C012_");
      }
    });
  });
});
