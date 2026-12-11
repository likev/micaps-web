// reload_preset_preserve_step.test.js - Verifies btn-reload-preset preserves the user's
// selected timeline step length across observation (Surface, Upper-Air, Satellite, Radar)
// and NWP preset reloads while still fetching the latest catalog data.

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { syncObservationTimeline } from "../src/utils/timelineSync.js";
import { loadPresetGroup } from "../src/services/presetLoader.js";
import { clearDataCache } from "../src/api/apiClient.js";
import { clearWindowWeatherLayers } from "../src/ui/layerControl.js";
import { clearLegends } from "../src/ui/legend.js";
import { cancelScheduledPrefetch } from "../src/services/prefetchService.js";
import { getCurrentActiveWinId, setCurrentActiveWinId } from "../src/lib/stores/layersCore.js";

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

function createMockMap() {
  const sources = new Map();
  const layers = new Map();
  return {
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
      getWest: () => 95,
      getEast: () => 135,
      getSouth: () => 15,
      getNorth: () => 50,
      toArray: () => [[95, 15], [135, 50]],
    }),
    getZoom: () => 4,
    getStyle: () => ({ layers: Array.from(layers.values()), sources: Object.fromEntries(sources.entries()) }),
    on: () => {},
    off: () => {},
    setLayoutProperty: () => {},
    setPaintProperty: () => {},
  };
}

describe("btn-reload-preset preserves timeline step length", () => {
  let originalFetch;
  let originalActiveWinId;
  let createdWins = [];

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalActiveWinId = getCurrentActiveWinId();
    createdWins = [];
    clearDataCache();
  });

  afterEach(() => {
    for (const w of createdWins) {
      cancelScheduledPrefetch(w);
      clearWindowWeatherLayers(w);
      clearLegends(w);
    }
    setCurrentActiveWinId(originalActiveWinId);
    globalThis.fetch = originalFetch;
    clearDataCache();
  });

  it("syncObservationTimeline with forceLatest + preserveStep keeps custom step for Surface, Upper-Air, Satellite, and Radar while landing on latest file", async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("SURFACE")) {
        return makeResponse([
          { name: "20261211020000.000", size: 500 },
          { name: "20261211080000.000", size: 500 },
          { name: "20261211140000.000", size: 500 },
        ]);
      }
      if (u.includes("UPPER_AIR")) {
        return makeResponse([
          { name: "20261210080000.000", size: 500 },
          { name: "20261210200000.000", size: 500 },
          { name: "20261211080000.000", size: 500 },
        ]);
      }
      if (u.includes("SATELLITE") || u.includes("FY4B")) {
        return makeResponse([
          { name: "C012_20261211080000_FY4B.AWX", size: 500 },
          { name: "C012_20261211081500_FY4B.AWX", size: 500 },
          { name: "C012_20261211083000_FY4B.AWX", size: 500 },
        ]);
      }
      if (u.includes("SWAN")) {
        return makeResponse([
          { name: "20261211080000.000", size: 500 },
          { name: "20261211080600.000", size: 500 },
          { name: "20261211081200.000", size: 500 },
        ]);
      }
      return makeResponse([], 200);
    };

    // Surface with 6h step
    const winSurface = { id: "win-reload-sfc", stepLength: 6 };
    const sfcFile = await syncObservationTimeline("SURFACE/PLOT_GLOBAL_3H", null, "Surface Synoptic", winSurface, {
      forceLatest: true,
      preserveStep: true,
    });
    expect(sfcFile).toBe("20261211140000.000");
    expect(winSurface.stepLength).toBe(6);
    expect(winSurface._obsTimeline.stepLength).toBe(6);

    // Upper-Air with 24h step
    const winUpper = { id: "win-reload-ua", stepLength: 24 };
    const uaFile = await syncObservationTimeline("UPPER_AIR/PLOT/500", null, "500 hPa Upper-Air", winUpper, {
      forceLatest: true,
      preserveStep: true,
    });
    expect(uaFile).toBe("20261211080000.000");
    expect(winUpper.stepLength).toBe(24);
    expect(winUpper._obsTimeline.stepLength).toBe(24);

    // FY-4B Satellite with 15m (0.25h) step
    const winSat = { id: "win-reload-sat", stepLength: 0.25 };
    const satFile = await syncObservationTimeline("SATELLITE/FY4B/L1/CHINA", null, "FY-4B Cloud", winSat, {
      forceLatest: true,
      preserveStep: true,
      level: 12,
    });
    expect(satFile).toBe("C012_20261211083000_FY4B.AWX");
    expect(winSat.stepLength).toBe(0.25);
    expect(winSat._obsTimeline.stepLength).toBe(0.25);

    // SWAN Radar with 6m (0.1h) step
    const winRadar = { id: "win-reload-radar", stepLength: 0.1 };
    const radarFile = await syncObservationTimeline("SWAN_PRODUCT/CR", null, "SWAN CR", winRadar, {
      forceLatest: true,
      preserveStep: true,
    });
    expect(radarFile).toBe("20261211081200.000");
    expect(winRadar.stepLength).toBe(0.1);
    expect(winRadar._obsTimeline.stepLength).toBe(0.1);

    // Without preserveStep (brand-new preset load), forceLatest still resets to default step
    const winFresh = { id: "win-fresh-sfc", stepLength: 6 };
    await syncObservationTimeline("SURFACE/PLOT_GLOBAL_3H", null, "Surface Synoptic", winFresh, {
      forceLatest: true,
    });
    expect(winFresh.stepLength).toBe(3);
  });

  it("loadPresetGroup with preserveStep=true preserves FY-4B 15m step and NWP 12h step on reload", async () => {
    const map = createMockMap();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/catalog/tree")) {
        if (u.includes("FY4B") || u.includes("SATELLITE")) {
          return makeResponse([
            { name: "C012_20261211080000_FY4B.AWX", size: 500 },
            { name: "C012_20261211081500_FY4B.AWX", size: 500 },
          ]);
        }
        return makeResponse([
          { name: "2026121108.024", size: 500 },
          { name: "2026121108.048", size: 500 },
        ]);
      }
      if (u.includes("/api/data")) {
        return makeResponse({
          type: "grid",
          header: { start_lon: 100, end_lon: 118, start_lat: 20, end_lat: 38, dx: 3, dy: 3, n_lon: 7, n_lat: 7 },
          values: Array.from({ length: 7 }, (_, j) => Array.from({ length: 7 }, (_, i) => 220 + i * 3 + j * 2)),
          stats: { min: 220, max: 250 },
        });
      }
      return makeResponse({}, 404);
    };

    // 1. Satellite obs preset reload at 15m (0.25h) step
    const satWin = {
      id: "win-reload-sat-group",
      isObservation: true,
      level: 12,
      stepLength: 0.25,
      obsTime: null,
      _obsTimeline: null,
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(satWin);
    const satGroup = {
      id: "satellite-fy4b-china",
      name: "FY-4B Cloud",
      isObservation: true,
      hasLevel: true,
      defaultLevel: 12,
      layers: [
        {
          id: "fy4b-ir",
          type: "contour",
          model: "SATELLITE",
          element: "FY4B",
          path: "SATELLITE/FY4B/L1/CHINA",
          level: 12,
          isObservation: true,
          render: { showFill: true, showLine: false },
        },
      ],
    };

    await loadPresetGroup(map, satGroup, null, 12, satWin, false, 1, { preserveStep: true });
    expect(satWin.stepLength).toBe(0.25);
    expect(satWin._obsTimeline?.stepLength).toBe(0.25);

    // 2. NWP preset reload at 12h step and +48h period
    const nwpWin = {
      id: "win-reload-nwp-group",
      isObservation: false,
      model: "ECMWF_HR",
      level: 500,
      period: 48,
      stepLength: 12,
      forecastCycle: "2026121108",
      loadSeq: 1,
      layers: [],
    };
    createdWins.push(nwpWin);
    const nwpGroup = {
      id: "ec-500-hgt",
      name: "ECMWF 500hPa HGT",
      isObservation: false,
      hasLevel: true,
      defaultLevel: 500,
      layers: [
        {
          id: "contour-ecmwf_hr-hgt-500",
          type: "contour",
          model: "ECMWF_HR",
          element: "HGT",
          level: 500,
          render: { showFill: true, showLine: true },
        },
      ],
    };

    await loadPresetGroup(map, nwpGroup, 48, 500, nwpWin, false, 1, { preserveStep: true });
    expect(nwpWin.stepLength).toBe(12);
    expect(nwpWin._nwpTimeline?.stepLength).toBe(12);
    expect(nwpWin.period).toBe(48);
  });

  it("NavBar.svelte and App.svelte wire preserveStep for btn-reload-preset", () => {
    const navBarSrc = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/NavBar.svelte"), "utf8");
    const appSrc = fs.readFileSync(path.resolve(import.meta.dir, "../src/App.svelte"), "utf8");

    expect(navBarSrc).toContain("onLoadData(group, targetLevel, null, { isReload: true, preserveStep: true })");
    expect(appSrc).toContain("loadDataOpts?.preserveStep ||");
    expect(appSrc).toContain("isHighCadence: isRadarOrHighCadenceGroup(focusedGroupForStep)");
    expect(appSrc).toContain("{ preserveStep: true }");
  });
});
