// dataset_group_focus.test.js
// Verifies dataset-based layer grouping (including derived layers),
// click-to-focus ownership of timeline / NavBar / Up-Down vertical level stepping,
// and isolated level/channel transitions when multiple datasets are overlaid.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  applyPresetToWindow,
  applyOverlayPresetToWindow,
  getFocusedDatasetGroup,
  getLayerGroupId,
  groupWindowLayersByDataset,
  setFocusedDatasetGroup,
  snapshotFocusedGroupState,
  removeDatasetGroupFromWindow,
} from "../src/lib/services/appWorkflow.js";
import { loadPresetGroup } from "../src/services/presetLoader.js";
import { changeVerticalLevel } from "../src/services/levelController.js";
import { cancelScheduledPrefetch } from "../src/services/prefetchService.js";
import { getLayersForWindow, clearLayersForWindow } from "../src/ui/layers/layerStore.js";
import { syncObservationTimeline } from "../src/utils/timelineSync.js";
import { getObsStepOptions, isSatelliteGroup } from "../src/ui/timeline/timelineMath.js";
import { clearDataCache } from "../src/api/apiClient.js";
import { createMockMap } from "./helpers/mockMap.js";

const SRC_DIR = path.resolve(import.meta.dir, "../src");
const readSrc = (rel) => fs.readFileSync(path.join(SRC_DIR, rel), "utf8");

const UPPER_AIR_GROUP = {
  id: "composite-upperair-500",
  name: "500 hPa Upper-Air Sounding",
  name_en: "500 hPa Upper-Air Sounding",
  name_zh: "500 hPa 高空探空填图",
  category: "Upper-Air Observations",
  isObservation: true,
  hasLevel: true,
  defaultLevel: 500,
  levels: [1000, 925, 850, 700, 500, 400, 300, 200, 100],
  layers: [
    {
      id: "upperair-obs-500",
      type: "station",
      model: "UPPER_AIR",
      element: "PLOT",
      level: 500,
      path: "UPPER_AIR/PLOT/500",
      name: "500 hPa Sounding Station Plots",
    },
  ],
};

const SURFACE_GROUP = {
  id: "composite-surface",
  name: "Surface Synoptic",
  name_en: "Surface Synoptic",
  name_zh: "地面综合天气形势",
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
  levels: [1000, 925, 850, 700, 500, 300, 200],
  layers: [
    {
      id: "hgt",
      type: "contour",
      model: "ECMWF_HR",
      element: "HGT",
      path: "ECMWF_HR/HGT/500",
      level: 500,
    },
  ],
};

const MOCK_SOUNDING_STATIONS = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", geometry: { type: "Point", coordinates: [110.0, 30.0] }, properties: { station_id: "57494", height: 5640, temperature: -14.0, dewpoint: -18.0, wind_dir: 270, wind_speed: 18 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [116.4, 39.9] }, properties: { station_id: "54511", height: 5560, temperature: -18.0, dewpoint: -24.0, wind_dir: 290, wind_speed: 22 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [121.4, 31.2] }, properties: { station_id: "58362", height: 5720, temperature: -12.0, dewpoint: -15.0, wind_dir: 250, wind_speed: 20 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [113.2, 23.1] }, properties: { station_id: "59287", height: 5880, temperature: -6.0, dewpoint: -8.0, wind_dir: 220, wind_speed: 12 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [104.0, 30.6] }, properties: { station_id: "56294", height: 5700, temperature: -11.0, dewpoint: -16.0, wind_dir: 260, wind_speed: 16 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [108.9, 34.3] }, properties: { station_id: "57036", height: 5620, temperature: -15.0, dewpoint: -22.0, wind_dir: 280, wind_speed: 19 } },
  ],
};

function makeMockGrid(val = 260) {
  return {
    type: "grid",
    nx: 4,
    ny: 4,
    lonStart: 100,
    lonEnd: 130,
    latStart: 20,
    latEnd: 50,
    values: Array(16).fill(val),
    stats: { min: val - 10, max: val + 10 },
  };
}

describe("Dataset Layer Grouping & Focused Group Ownership", () => {
  const originalFetch = globalThis.fetch;
  let win;
  let map;

  beforeEach(() => {
    clearDataCache();
    win = {
      id: "win-focus-test",
      winIdx: 0,
      period: 24,
      level: 500,
      isObservation: true,
      loadSeq: 0,
      activeGroup: null,
      layers: [],
    };
    clearLayersForWindow(win);
    map = createMockMap();
    map.getContainer = () => null;
    win.map = map;
  });

  afterEach(() => {
    cancelScheduledPrefetch(win);
    clearLayersForWindow(win);
    globalThis.fetch = originalFetch;
  });

  describe("1. Dataset Grouping with Derived Layers", () => {
    it("groups base + auto-derived + user-derived layers under their parent dataset and separates basemap", () => {
      applyPresetToWindow(win, UPPER_AIR_GROUP, 500);
      applyOverlayPresetToWindow(win, SURFACE_GROUP, null);
      applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);

      const flatLayers = [
        { id: "layer-fy4b_china_grouped", name: "FY-4B CHINA", type: "contour", model: "SATELLITE", groupId: "preset-fy4b_china_grouped" },
        { id: "contour-surface-slp", name: "Derived SLP", type: "contour", model: "SURFACE", derivedFrom: "surface-obs" },
        { id: "surface-obs", name: "Surface Station Plots", type: "station", model: "SURFACE", groupId: "composite-surface" },
        { id: "contour-sounding-dtd-500", name: "500 hPa Derived DTD", type: "contour", model: "UPPER_AIR", derivedFrom: "upperair-obs-500" },
        { id: "contour-sounding-tmp-500", name: "500 hPa Derived TMP", type: "contour", model: "UPPER_AIR", derivedFrom: "upperair-obs-500" },
        { id: "contour-sounding-hgt-500", name: "500 hPa Derived HGT", type: "contour", model: "UPPER_AIR", derivedFrom: "upperair-obs-500" },
        { id: "upperair-obs-500", name: "500 hPa Sounding", type: "station", model: "UPPER_AIR", groupId: "composite-upperair-500" },
        { id: "layer-pmtiles-dark", name: "Basemap", type: "pmtiles", removable: false },
      ];

      const grouped = groupWindowLayersByDataset(flatLayers, win.activeGroup);
      expect(grouped.baseLayers.length).toBe(1);
      expect(grouped.baseLayers[0].layer.id).toBe("layer-pmtiles-dark");

      expect(grouped.groups.length).toBe(3);
      const uaGroup = grouped.groups.find((g) => g.id === "composite-upperair-500");
      const sfcGroup = grouped.groups.find((g) => g.id === "composite-surface");
      const cloudGroup = grouped.groups.find((g) => g.id === "preset-fy4b_china_grouped");

      expect(uaGroup.items.map((e) => e.layer.id)).toEqual([
        "contour-sounding-dtd-500",
        "contour-sounding-tmp-500",
        "contour-sounding-hgt-500",
        "upperair-obs-500",
      ]);
      expect(sfcGroup.items.map((e) => e.layer.id)).toEqual([
        "contour-surface-slp",
        "surface-obs",
      ]);
      expect(cloudGroup.items.map((e) => e.layer.id)).toEqual([
        "layer-fy4b_china_grouped",
      ]);
      // Cloud (15 min) should be initially focused over Surface (3h) and Upper-Air (12h)
      expect(cloudGroup.isFocused).toBe(true);
      expect(uaGroup.isFocused).toBe(false);
      expect(sfcGroup.isFocused).toBe(false);
    });
  });

  describe("2. Focus Switching & Descriptor Snapshotting", () => {
    it("switches level, levels list, observation mode, and preserves per-group timelines across focus switches", () => {
      applyPresetToWindow(win, UPPER_AIR_GROUP, 500);
      win._obsTimeline = {
        files: ["20261016080000.000", "20261016200000.000"],
        file: "20261016080000.000",
        path: "UPPER_AIR/PLOT/500",
        isUpper: true,
        stepLength: 12,
      };

      applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);
      expect(getFocusedDatasetGroup(win).id).toBe("preset-fy4b_china_grouped");
      expect(win.level).toBe(12);
      expect(win.activeGroup.levels).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

      // Simulate cloud loading its 15m timeline
      win._obsTimeline = {
        files: ["C012_20261016080000_FY4B.AWX", "C012_20261016081500_FY4B.AWX"],
        file: "C012_20261016081500_FY4B.AWX",
        path: "SATELLITE/FY4B/L1/CHINA",
        isUpper: false,
        stepLength: 0.25,
      };
      snapshotFocusedGroupState(win);

      // Click/focus Upper-Air group
      const uaFocused = setFocusedDatasetGroup(win, "composite-upperair-500");
      expect(uaFocused.id).toBe("composite-upperair-500");
      expect(win.focusedGroupId).toBe("composite-upperair-500");
      expect(win.level).toBe(500);
      expect(win.activeGroup.hasLevel).toBe(true);
      expect(win.activeGroup.levels).toEqual([1000, 925, 850, 700, 500, 400, 300, 200, 100]);
      expect(uaFocused.obsTimeline.stepLength).toBe(12);

      // Update Upper-Air to 700 hPa, then focus back to Cloud
      win.level = 700;
      const cloudFocused = setFocusedDatasetGroup(win, "preset-fy4b_china_grouped");
      expect(cloudFocused.id).toBe("preset-fy4b_china_grouped");
      expect(win.level).toBe(12);
      expect(win.activeGroup.levels).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
      expect(cloudFocused.obsTimeline.stepLength).toBe(0.25);

      // Focusing Upper-Air again remembers 700 hPa!
      const uaAgain = setFocusedDatasetGroup(win, "composite-upperair-500");
      expect(uaAgain.level).toBe(700);
      expect(win.level).toBe(700);
    });

    it("toggles hasLevel and isObservation cleanly across Surface and NWP overlaid groups", () => {
      applyPresetToWindow(win, SURFACE_GROUP, null);
      applyOverlayPresetToWindow(win, NWP_500_GROUP, 500);

      // NWP has vertical levels while Surface does not, so NWP gets initial focus
      expect(getFocusedDatasetGroup(win).id).toBe("composite-500hpa");
      expect(win.level).toBe(500);

      // Focus Surface -> hasLevel becomes false, win.level becomes null, isObservation becomes true
      setFocusedDatasetGroup(win, "composite-surface");
      expect(win.activeGroup.hasLevel).toBe(false);
      expect(win.level).toBeNull();
      expect(win.isObservation).toBe(true);

      // Focus NWP -> hasLevel becomes true, win.level becomes 500, isObservation becomes false, model is ECMWF_HR
      setFocusedDatasetGroup(win, "composite-500hpa");
      expect(win.activeGroup.hasLevel).toBe(true);
      expect(win.level).toBe(500);
      expect(win.isObservation).toBe(false);
      expect(win.model).toBe("ECMWF_HR");
    });

    it("removeDatasetGroupFromWindow removes the group and shifts focus to the next remaining group", () => {
      applyPresetToWindow(win, UPPER_AIR_GROUP, 500);
      applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);
      expect(getFocusedDatasetGroup(win).id).toBe("preset-fy4b_china_grouped");

      const next = removeDatasetGroupFromWindow(win, "preset-fy4b_china_grouped");
      expect(next.id).toBe("composite-upperair-500");
      expect(win.focusedGroupId).toBe("composite-upperair-500");
      expect(win.level).toBe(500);
      expect(win.activeGroup.datasetGroups.length).toBe(1);
      expect(win.activeGroup.isOverlay).toBe(false);
      expect(win.activeGroup.layers.every((l) => l.groupId === "composite-upperair-500")).toBe(true);
    });
  });

  describe("3. Isolated Vertical Level Stepping in Overlay Mode (Upper-Air + FY-4B Cloud)", () => {
    it("changes ONLY Upper-Air (500 -> 700 hPa) when Upper-Air is focused, and ONLY Cloud (Ch12 -> Ch13) when Cloud is focused", async () => {
      const requestedUrls = [];
      globalThis.fetch = async (url) => {
        const u = String(url);
        requestedUrls.push(u);
        if (u.includes("/api/catalog/tree") && u.includes("UPPER_AIR")) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              { name: "20261016080000.000", type: "file" },
              { name: "20261016200000.000", type: "file" },
            ],
          };
        }
        if (u.includes("/api/catalog/tree") && u.includes("FY4B")) {
          const isCh13 = u.includes("level=13") || u.includes("channel=13") || u.includes("/13");
          const prefix = isCh13 ? "C013" : "C012";
          return {
            ok: true,
            status: 200,
            json: async () => [
              { name: `${prefix}_20261016080000_FY4B.AWX`, type: "file" },
              { name: `${prefix}_20261016081500_FY4B.AWX`, type: "file" },
            ],
          };
        }
        if (u.includes("/api/data/station")) {
          if (u.includes("700")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                type: "FeatureCollection",
                features: MOCK_SOUNDING_STATIONS.features.map((f, idx) => ({
                  ...f,
                  properties: {
                    ...f.properties,
                    height: 2960 + idx * 45,
                    temperature: -4.0 + idx * 2.5,
                  },
                })),
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => MOCK_SOUNDING_STATIONS,
          };
        }
        if (u.includes("/api/data/grid") || u.includes("/api/data/fy4b") || u.includes("/api/data/")) {
          const isCh13 = u.includes("C013") || u.includes("level=13");
          return {
            ok: true,
            status: 200,
            json: async () => makeMockGrid(isCh13 ? 250 : 270),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };

      // 1. Load Upper-Air 500 hPa
      applyPresetToWindow(win, UPPER_AIR_GROUP, 500);
      await loadPresetGroup(map, win.activeGroup, 24, 500, win, false, ++win.loadSeq);

      let live = getLayersForWindow(win);
      expect(live.some((l) => l.id === "upperair-obs-500" && l.groupId === "composite-upperair-500")).toBe(true);
      expect(live.some((l) => l.id === "contour-sounding-hgt-500")).toBe(true);
      // Every derived sounding contour belongs to Upper-Air group AND inherits parent's exact sampleTimes
      const uaStation = live.find((l) => l.id === "upperair-obs-500");
      expect(Array.isArray(uaStation?.sampleTimes) && uaStation.sampleTimes.length > 0).toBe(true);
      for (const c of live.filter((l) => l.id.startsWith("contour-sounding-"))) {
        expect(getLayerGroupId(c, win.activeGroup, live)).toBe("composite-upperair-500");
        expect(c.sampleTimes).toEqual(uaStation.sampleTimes);
      }

      // 2. Overlay FY-4B Cloud (Ch12)
      const overlayRes = applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, false, ++win.loadSeq, {
        overlay: true,
        overlayLayers: overlayRes.addedLayers,
      });

      live = getLayersForWindow(win);
      expect(live.some((l) => l.id === "upperair-obs-500")).toBe(true);
      expect(live.some((l) => l.id === "layer-fy4b_china_grouped" && Number(l.level) === 12)).toBe(true);

      // 3. Focus Upper-Air and step 500 -> 700 hPa
      setFocusedDatasetGroup(win, "composite-upperair-500");
      await changeVerticalLevel(map, 0, 700, win);

      live = getLayersForWindow(win);
      // Upper-Air moved cleanly from 500 -> 700 hPa (old 500 removed, new 700 added)
      expect(live.some((l) => l.id === "upperair-obs-500")).toBe(false);
      expect(live.some((l) => l.id === "contour-sounding-hgt-500")).toBe(false);
      expect(live.some((l) => l.id === "upperair-obs-700" && l.groupId === "composite-upperair-500")).toBe(true);
      expect(live.some((l) => l.id === "contour-sounding-hgt-700" && getLayerGroupId(l, win.activeGroup, live) === "composite-upperair-500")).toBe(true);
      // Cloud remained UNTOUCHED at Ch12!
      const cloudAfterUa = live.find((l) => l.id === "layer-fy4b_china_grouped");
      expect(cloudAfterUa).toBeDefined();
      expect(Number(cloudAfterUa.level)).toBe(12);

      // 4. Focus FY-4B Cloud and step Ch12 -> Ch13
      setFocusedDatasetGroup(win, "preset-fy4b_china_grouped");
      await changeVerticalLevel(map, 0, 13, win);

      live = getLayersForWindow(win);
      // Cloud updated to Ch13!
      const cloudAfterCh13 = live.find((l) => l.id === "layer-fy4b_china_grouped");
      expect(cloudAfterCh13).toBeDefined();
      expect(Number(cloudAfterCh13.level)).toBe(13);
      expect(cloudAfterCh13.groupId).toBe("preset-fy4b_china_grouped");
      // Upper-Air 700 hPa station + derived contours remained UNTOUCHED!
      expect(live.some((l) => l.id === "upperair-obs-700")).toBe(true);
      expect(live.some((l) => l.id === "contour-sounding-hgt-700")).toBe(true);
    });

    it("updates timeline mode, step options, and stepLength when overlaying FY-4B Cloud onto Upper-Air", async () => {
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes("/api/catalog/tree") && u.includes("UPPER_AIR")) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              { name: "20261016080000.000", size: 5000 },
              { name: "20261016200000.000", size: 5000 },
            ],
          };
        }
        if (u.includes("/api/catalog/tree") && u.includes("FY4B")) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              { name: "C012_20261016080000_FY4B.AWX", size: 5000 },
              { name: "C012_20261016081500_FY4B.AWX", size: 5000 },
              { name: "C012_20261016083000_FY4B.AWX", size: 5000 },
              { name: "C012_20261016084500_FY4B.AWX", size: 5000 },
              { name: "C012_20261016090000_FY4B.AWX", size: 5000 },
            ],
          };
        }
        if (u.includes("/api/data/station")) {
          return { ok: true, status: 200, json: async () => MOCK_SOUNDING_STATIONS };
        }
        return { ok: true, status: 200, json: async () => makeMockGrid(270) };
      };

      // 1. Load Upper-Air 500 hPa (12h upper-air timeline)
      applyPresetToWindow(win, UPPER_AIR_GROUP, 500);
      await loadPresetGroup(map, win.activeGroup, 24, 500, win, false, ++win.loadSeq);
      expect(win._obsTimeline.isUpper).toBe(true);
      expect(win._obsTimeline.stepLength).toBe(12);

      // 2. Overlay FY-4B Cloud (combined win.title still contains "Upper-Air Sounding"!)
      const overlayRes = applyOverlayPresetToWindow(win, CLOUD_GROUP, 12);
      expect(win.title).toContain("Upper-Air Sounding");
      await loadPresetGroup(map, win.activeGroup, 24, 12, win, false, ++win.loadSeq, {
        overlay: true,
        overlayLayers: overlayRes.addedLayers,
      });

      // Timeline must switch out of Upper-Air mode and adopt Cloud's step options & default step
      expect(win._obsTimeline.isUpper).toBe(false);
      expect(win._obsTimelinePath).toBe("SATELLITE/FY4B/L1/CHINA");
      expect(win._obsTimeline.stepLength).toBe(3);
      expect(win.stepLength).toBe(3);

      const focused = getFocusedDatasetGroup(win);
      const stepOpts = getObsStepOptions({
        isUpper: win._obsTimeline.isUpper,
        isSatellite: isSatelliteGroup(focused),
        path: win._obsTimelinePath,
      });
      expect(stepOpts).toEqual([0.25, 0.5, 1, 3, 6, 12, 24]);

      // Direct guard: syncObservationTimeline must not misclassify SATELLITE path when winTitle contains "Upper-Air"
      const directWin = { id: "win-direct", stepLength: 12 };
      await syncObservationTimeline(
        "SATELLITE/FY4B/L1/CHINA",
        "20261016080000.000",
        "500 hPa Upper-Air Sounding + FY-4B CHINA (Ch12)",
        directWin,
        { forceLatest: false, resetStep: true, matchByTimestamp: true, level: 12 }
      );
      expect(directWin._obsTimeline.isUpper).toBe(false);
      expect(directWin._obsTimeline.stepLength).toBe(3);
    });
  });

  describe("4. UI Component & App Wiring", () => {
    it("LayersPanel renders grouped dataset cards with focus, visibility, and remove controls while preserving drag wrapper", () => {
      const src = readSrc("components/LayersPanel.svelte");
      expect(src).toContain("groupWindowLayersByDataset");
      expect(src).toContain("dataset-group-card");
      expect(src).toContain("dataset-group-header");
      expect(src).toContain("onFocusGroup");
      expect(src).toContain("onToggleGroupVisible");
      expect(src).toContain("onRemoveGroup");
      expect(src).toContain("layer-row-drag-wrapper");
    });

    it("NavBar and TimeSlider scope selectors and cadence to the focused dataset group", () => {
      const navSrc = readSrc("components/NavBar.svelte");
      expect(navSrc).toContain("getFocusedDatasetGroup");
      expect(navSrc).toContain("focusedGroup");

      const tsSrc = readSrc("components/TimeSlider.svelte");
      expect(tsSrc).toContain("getFocusedDatasetGroup");
      expect(tsSrc).toContain("focusedLayers");

      const mtSrc = readSrc("components/timeline/MultiTrackTimeline.svelte");
      expect(mtSrc).toContain("layer.derivedFrom");
      expect(mtSrc).toContain("effectiveSampleTimes");
    });

    it("App.svelte wires dataset group focus, visibility, removal, and Up/Down stepping to focused group", () => {
      const appSrc = readSrc("App.svelte");
      expect(appSrc).toContain("handleFocusDatasetGroup");
      expect(appSrc).toContain("handleToggleDatasetGroupVisibility");
      expect(appSrc).toContain("handleRemoveDatasetGroup");
      expect(appSrc).toContain("onFocusGroup={handleFocusDatasetGroup}");
      expect(appSrc).toContain("getFocusedDatasetGroup(w)");
    });
  });
});
