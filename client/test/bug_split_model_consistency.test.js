import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  createDefaultTab,
  createDefaultWindow,
  applyAutoAllocation,
  replaceModelToken,
  rewriteLayerModel,
  syncLiveLayerStylesToGroup,
} from "../src/lib/stores/tabsCore.js";
import { clearAllWeatherLayersFromMap, loadPresetGroup } from "../src/services/presetLoader.js";
import { addOrUpdateLayer, clearWindowWeatherLayers, getLayersForWindow } from "../src/ui/layerControl.js";
import { PRESET_GROUPS } from "../src/config/presets.js";
import { clearDataCache } from "../src/api/apiClient.js";
import { readSrcText } from "./helpers/cssText.js";

describe("Split-Model consistency: no _HR_HR_HR, same init cycle, same palette", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearDataCache();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearDataCache();
  });

  test("replaceModelToken is idempotent and never duplicates _HR or _MESO suffixes", () => {
    expect(replaceModelToken("Rain12 ECMWF_HR", "ECMWF_HR", "ECMWF_HR")).toBe("Rain12 ECMWF_HR");
    expect(replaceModelToken("Rain12 ECMWF_HR", "ECMWF_HR", "CMA_GFS")).toBe("Rain12 CMA_GFS");
    expect(replaceModelToken("Rain12 ECMWF", "ECMWF_HR", "CMA_GFS")).toBe("Rain12 CMA_GFS");
    expect(replaceModelToken("Rain12 CMA_GFS", "CMA_GFS", "CMA_MESO")).toBe("Rain12 CMA_MESO");
    expect(replaceModelToken("Rain12 CMA_MESO", "CMA_MESO", "ECMWF_HR")).toBe("Rain12 ECMWF_HR");
    expect(
      replaceModelToken("contour-ecmwf_hr-rain12", "ECMWF_HR", "ECMWF_HR", { caseInsensitive: true })
    ).toBe("contour-ecmwf_hr-rain12");
    expect(
      replaceModelToken("contour-ecmwf-rain12", "ECMWF_HR", "CMA_GFS", { caseInsensitive: true })
    ).toBe("contour-cma_gfs-rain12");
  });

  test("applyAutoAllocation('model') repeated passes never corrupt layer names/ids into _HR_HR_HR", () => {
    const tab = createDefaultTab(0);
    tab.layout = "2x2";
    while (tab.windows.length < 4) {
      const idx = tab.windows.length;
      const w = createDefaultWindow(idx, tab.id);
      w.uid = idx;
      w.id = `tab-0-win-${idx}`;
      tab.windows.push(w);
    }

    const baseWin = tab.windows[0];
    baseWin.model = "ECMWF_HR";
    baseWin.element = "RAIN12";
    baseWin.level = null;
    baseWin.hasLevel = false;
    baseWin.forecastCycle = "26121520";
    baseWin.period = 24;
    baseWin.activeGroup = {
      id: "composite-rain12",
      name: "{model-name: ECMWF_HR} Rain12",
      hasLevel: false,
      layers: [
        {
          id: "contour-ECMWF_HR-RAIN12",
          name: "Rain12 ECMWF_HR",
          type: "contour",
          model: "ECMWF_HR",
          element: "RAIN12",
          path: "ECMWF_HR/RAIN12",
          render: {
            colormap: "RAIN",
            palettePath: "/palettes/RAIN/dark-rain-24h.xml",
            showRaster: true,
          },
        },
      ],
    };

    // Simulate tabsCore + App.svelte + repeated user re-triggers
    applyAutoAllocation(tab, "model", baseWin);
    for (const w of tab.windows) {
      for (const l of w.activeGroup.layers) {
        rewriteLayerModel(l, w.model);
      }
    }
    applyAutoAllocation(tab, "model", baseWin);

    for (const w of tab.windows) {
      const l = w.activeGroup.layers[0];
      expect(l.name).not.toContain("_HR_HR");
      expect(l.name).not.toContain("_MESO_MESO");
      expect(l.id).not.toContain("_HR_HR");
      expect(l.id).not.toContain("_hr_hr");
      expect(l.name).toBe(`Rain12 ${w.model}`);
      expect(l.model).toBe(w.model);
      expect(w.forecastCycle).toBe("26121520");
    }
  });

  test("syncLiveLayerStylesToGroup carries baseWin live custom palettePath (and explicit null reset) to split-model panes", () => {
    const group = {
      id: "composite-rain12",
      name: "{model-name: ECMWF_HR} Rain12",
      hasLevel: false,
      layers: [
        {
          id: "rain12-ec",
          name: "Rain12 ECMWF_HR",
          type: "contour",
          model: "ECMWF_HR",
          element: "RAIN12",
          render: {
            colormap: "RAIN",
            palettePath: "/palettes/RAIN/dark-rain-24h.xml",
            opacity: 0.55,
          },
        },
      ],
    };

    // Case 1: operator chose a different XML palette live
    syncLiveLayerStylesToGroup(group, [
      {
        id: "rain12-ec",
        model: "ECMWF_HR",
        element: "RAIN12",
        visible: true,
        colormap: "palette:rain12-ec",
        config: {
          palettePath: "/palettes/RAIN/light-rain12.xml",
          opacity: 0.85,
          showRaster: true,
          showFill: false,
        },
      },
    ]);

    expect(group.layers[0].render.palettePath).toBe("/palettes/RAIN/light-rain12.xml");
    expect(group.layers[0].config.palettePath).toBe("/palettes/RAIN/light-rain12.xml");
    expect(group.layers[0].render.opacity).toBe(0.85);

    // Case 2: operator explicitly reset palette back to built-in default (palettePath: null)
    syncLiveLayerStylesToGroup(group, [
      {
        id: "rain12-ec",
        model: "ECMWF_HR",
        element: "RAIN12",
        visible: true,
        colormap: null,
        config: {
          palettePath: null,
          opacity: 0.7,
        },
      },
    ]);

    expect(group.layers[0].render.palettePath).toBeNull();
    expect(group.layers[0].config.palettePath).toBeNull();
    expect(group.layers[0].colormap).not.toStartWith("palette:");
  });

  test("clearAllWeatherLayersFromMap with skipSnapshot=true drops stale snapshots on reused split panes", () => {
    const fakeMap = {
      getLayer: () => null,
      getSource: () => null,
      removeLayer: () => {},
      removeSource: () => {},
    };
    const win = {
      id: "win-reused-palette",
      layerSnapshots: [
        {
          id: "rain12-ec",
          model: "CMA_GFS",
          element: "RAIN12",
          config: { palettePath: "/palettes/RAIN/old-stale.xml" },
        },
      ],
    };
    addOrUpdateLayer(
      {
        id: "rain12-ec",
        type: "contour",
        model: "CMA_GFS",
        element: "RAIN12",
        config: { palettePath: "/palettes/RAIN/old-stale.xml" },
      },
      win
    );

    clearAllWeatherLayersFromMap(fakeMap, win, { resetVisibility: true, skipSnapshot: true });
    expect(win.layerSnapshots).toBeNull();
    expect(getLayersForWindow(win).filter((l) => l.type !== "pmtiles")).toHaveLength(0);
    clearWindowWeatherLayers(win);
  });

  test("loadPresetGroup with preserveCycle=true keeps anchor init cycle and does not re-inject ECMWF_HR onto CMA_GFS", async () => {
    const origPreset = PRESET_GROUPS.find((g) => g.id === "composite-ecmwf-t2m") || PRESET_GROUPS[0];
    const testPresetId = "__test_split_model_preset__";
    PRESET_GROUPS.push({
      id: testPresetId,
      name: "{model-name: ECMWF_HR} Temp",
      hasLevel: false,
      layers: [
        {
          id: "contour-ecmwf_hr-tmp",
          name: "ECMWF_HR Temp",
          type: "contour",
          model: "ECMWF_HR",
          element: "TMP",
          path: "ECMWF_HR/TMP",
        },
      ],
    });

    try {
      // Mock server returning a DIFFERENT latest cycle ("26121602") for CMA_GFS
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes("/api/latest")) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({ latest: "26121602.024" }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ files: [] }),
        };
      };

      const fakeMap = {
        getLayer: () => null,
        getSource: () => null,
        removeLayer: () => {},
        removeSource: () => {},
        getStyle: () => ({ layers: [] }),
      };

      const group = {
        id: testPresetId,
        name: "{model-name: ECMWF_HR} Temp",
        hasLevel: false,
        layers: [
          {
            id: "contour-cma_gfs-tmp",
            name: "CMA_GFS Temp",
            type: "contour",
            model: "CMA_GFS",
            element: "TMP",
            path: "CMA_GFS/TMP",
            visible: false, // avoid map rendering
          },
        ],
      };

      const win = {
        id: "win-cma-gfs-split",
        winIdx: 1,
        model: "CMA_GFS",
        element: "TMP",
        forecastCycle: "26121520",
        period: 24,
        level: null,
        activeGroup: group,
      };

      await loadPresetGroup(fakeMap, group, 24, null, win, false, 1, {
        strictPeriod: true,
        preserveCycle: true,
        skipSnapshot: true,
      });

      // Must keep anchor init cycle "26121520", NOT jump to CMA_GFS latest "26121602"
      expect(win.forecastCycle).toBe("26121520");
      // Self-heal must NOT re-inject ECMWF_HR layer onto CMA_GFS window
      expect(group.layers).toHaveLength(1);
      expect(group.layers[0].model).toBe("CMA_GFS");
      clearWindowWeatherLayers(win);
    } finally {
      const idx = PRESET_GROUPS.findIndex((g) => g.id === testPresetId);
      if (idx !== -1) PRESET_GROUPS.splice(idx, 1);
      void origPreset;
    }
  });

  test("source contracts: weatherLoader resolves savedPalettePath before stale paletteKey & App uses rewriteLayerModel", () => {
    const weatherLoaderSrc = readSrcText("services/weatherLoader.js");
    const appSrc = readSrcText("App.svelte");
    const tabsCoreSrc = readSrcText("lib/stores/tabsCore.js");

    expect(weatherLoaderSrc).toContain("COLORMAPS[pathKey] || COLORMAPS[savedPalettePath]");
    expect(weatherLoaderSrc).not.toContain("COLORMAPS[paletteKey] || COLORMAPS[pathKey]");
    expect(appSrc).toContain("preserveCycle: true");
    expect(appSrc).toContain("skipSnapshot: w !== baseWin");
    expect(appSrc).toContain("syncLiveLayerStylesToGroup(baseWin.activeGroup");
    expect(appSrc).not.toContain("replaceAll(baseM");
    expect(tabsCoreSrc).not.toContain("replaceAll(baseM");
  });
});
