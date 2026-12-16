import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolveInitialBasemapScheme, setBasemapScheme } from "../src/map/mapInstance.js";
import { resolveDefaultScheme } from "../src/ui/layers/layerDefaults.js";
import { changeVerticalLevel } from "../src/services/levelController.js";
import { addOrUpdateLayer, clearWindowWeatherLayers, getLayersForWindow } from "../src/ui/layerControl.js";
import { clearDataCache } from "../src/api/apiClient.js";
import { readSrcText } from "./helpers/cssText.js";

describe("Theme sync (UI theme vs map basemap) & level-toggle HGT/TMP contour lines", () => {
  const origLocalStorage = globalThis.localStorage;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearDataCache();
  });

  afterEach(() => {
    if (origLocalStorage) {
      globalThis.localStorage = origLocalStorage;
    } else {
      delete globalThis.localStorage;
    }
    globalThis.fetch = origFetch;
    clearDataCache();
  });

  test("resolveInitialBasemapScheme & resolveDefaultScheme prioritize micaps-ui-theme over stale micaps-basemap-scheme", () => {
    const storage = {
      "micaps-ui-theme": "light",
      "micaps-basemap-scheme": "dark",
    };
    globalThis.localStorage = {
      getItem: (k) => storage[k] ?? null,
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: (k) => { delete storage[k]; },
    };

    expect(resolveInitialBasemapScheme()).toBe("light");
    expect(resolveDefaultScheme()).toBe("light");
  });

  test("setBasemapScheme applies immediately even when MapLibre isStyleLoaded() is false during tile loading after boot", () => {
    const storage = {};
    globalThis.localStorage = {
      getItem: (k) => storage[k] ?? null,
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: (k) => { delete storage[k]; },
    };

    const painted = [];
    let onceLoadCalls = 0;
    const mockMap = {
      __styleBootLoaded: true,
      isStyleLoaded: () => false, // MapLibre returns false while tiles/GeoJSON load!
      getStyle: () => ({ layers: [{ id: "background" }] }),
      getLayer: (id) => id === "background",
      setPaintProperty: (id, prop, val) => painted.push({ id, prop, val }),
      once: (ev) => { if (ev === "load") onceLoadCalls++; },
    };

    setBasemapScheme(mockMap, "light");

    expect(mockMap.__basemapScheme).toBe("light");
    expect(onceLoadCalls).toBe(0);
    expect(painted.some((p) => p.id === "background" && p.prop === "background-color")).toBe(true);
    expect(storage["micaps-ui-theme"]).toBe("light");
    expect(storage["micaps-basemap-scheme"]).toBe("light");
  });

  test("presets.js does not clobber stored user UI theme with config.json default scheme", () => {
    const presetsSrc = readSrcText("config/presets.js");
    expect(presetsSrc).toContain('!localStorage.getItem("micaps-ui-theme")');
  });

  test("changeVerticalLevel clears stale previous-level HGT/TMP interval & levels so contour lines do not vanish at 850/200 hPa", async () => {
    const renderedSources = new Map();
    const mockMap = {
      getLayer: (id) => renderedSources.has(id) ? { id } : null,
      getSource: (id) => {
        if (!renderedSources.has(id)) return null;
        return {
          _data: renderedSources.get(id),
          setData: (d) => renderedSources.set(id, d),
        };
      },
      addSource: (id, def) => renderedSources.set(id, def.data),
      addLayer: (def) => renderedSources.set(def.id, def),
      removeLayer: (id) => renderedSources.delete(id),
      removeSource: (id) => renderedSources.delete(id),
      setLayoutProperty: () => {},
      setPaintProperty: () => {},
      getStyle: () => ({ layers: [], sources: {} }),
    };

    // Mock 850 hPa HGT grid (values ~140..158 dam — completely disjoint from 500 hPa [500..600]!)
    const nLon = 6;
    const nLat = 6;
    const vals = [];
    for (let j = 0; j < nLat; j++) {
      for (let i = 0; i < nLon; i++) {
        vals.push(140 + i * 2 + j * 1.5);
      }
    }
    const grid850 = {
      header: { start_lon: 100, end_lon: 125, start_lat: 45, end_lat: 20, n_lon: nLon, n_lat: nLat, d_lon: 5, d_lat: -5 },
      values: vals,
      stats: { min: 140, max: 157.5 },
    };

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/latest")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ latest: "26121520.024" }),
        };
      }
      if (u.includes("/api/tree")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ files: [{ name: "26121520.024" }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => grid850,
      };
    };

    const win = {
      id: "win-level-hgt-test",
      winIdx: 0,
      model: "ECMWF_HR",
      element: "HGT",
      level: 500,
      period: 24,
      forecastCycle: "26121520",
      activeGroup: {
        id: "__test_hgt_level_toggle__",
        name: "{model-name: ECMWF_HR} {level: 500 hPa}",
        hasLevel: true,
        defaultLevel: 500,
        levels: [1000, 925, 850, 700, 500, 400, 300, 200, 100],
        layers: [
          {
            id: "hgt",
            name: "Geopotential Height (Lines)",
            type: "contour",
            model: "ECMWF_HR",
            element: "HGT",
            level: 500,
            render: {
              colormap: "HGT",
              showFill: false,
              showLine: true,
              interval: { start: 500, step: 4, end: 600 },
              levels: [500, 504, 508, 512, 516, 520, 524, 528, 532, 536, 540, 544, 548, 552, 556, 560, 564, 568, 572, 576, 580, 584, 588, 592, 596, 600],
            },
          },
        ],
      },
    };

    // Seed previous 500 hPa live layer with 500-hPa-specific interval/levels
    addOrUpdateLayer(
      {
        id: "hgt",
        type: "contour",
        model: "ECMWF_HR",
        element: "HGT",
        level: 500,
        visible: true,
        config: {
          showFill: false,
          showLine: true,
          interval: { start: 500, step: 4, end: 600 },
          levels: [500, 504, 508, 512, 516, 520, 588, 600],
        },
      },
      win
    );

    await changeVerticalLevel(mockMap, 0, 850, win);

    expect(win.level).toBe(850);
    // Preset render and live config must have dropped stale 500-hPa bounds
    expect(win.activeGroup.layers[0].render.levels).toBeUndefined();
    expect(win.activeGroup.layers[0].render.interval).toBeUndefined();
    const liveHgt = getLayersForWindow(win).find((l) => l.id === "hgt");
    expect(liveHgt).toBeDefined();
    expect(liveHgt.level).toBe(850);

    // Contour isoline source must actually have features (lines did NOT disappear!)
    const isolineFC = renderedSources.get("hgt-isoline-source");
    expect(isolineFC).toBeDefined();
    expect(Array.isArray(isolineFC.features)).toBe(true);
    expect(isolineFC.features.length).toBeGreaterThan(0);

    clearWindowWeatherLayers(win);
  });
});
