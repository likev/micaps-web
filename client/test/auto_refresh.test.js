import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { clearDataCache } from "../src/api/apiClient.js";
import {
  AUTO_REFRESH_INTERVAL_MS,
  isWindowAtLatestScan,
  resolveObsRefreshTarget,
  checkAndAutoRefreshWindow,
} from "../src/services/autoRefreshService.js";
import { clearAllWeatherLayersFromMap } from "../src/services/presetLoader.js";
import { addOrUpdateLayer, clearLayersForWindow } from "../src/lib/stores/layersCore.js";
import { createInitialAppState } from "../src/lib/stores/appCore.js";

function makeObsWindow(overrides = {}) {
  const files = [
    "20261210080000.000",
    "20261210110000.000",
    "20261210140000.000",
  ];
  const win = {
    id: "win-auto-obs",
    isObservation: true,
    obsTime: files[2],
    stepLength: 3,
    level: null,
    loadSeq: 1,
    _obsTimelinePath: "SURFACE/PLOT_GLOBAL_3H",
    _obsTimeline: {
      path: "SURFACE/PLOT_GLOBAL_3H",
      files,
      file: files[2],
      stepLength: 3,
      isUpper: false,
    },
    activeGroup: {
      id: "surface-plot",
      name: "Surface Plot",
      isObservation: true,
      hasLevel: false,
      layers: [
        {
          id: "surface-obs",
          type: "station",
          model: "SURFACE",
          element: "PLOT_GLOBAL_3H",
          path: "SURFACE/PLOT_GLOBAL_3H",
        },
      ],
    },
    ...overrides,
  };
  const timeline = {
    currentMode: "obs",
    isUpperAirMode: false,
    currentStepLength: 3,
    rawObsFiles: [...files],
    obsFiles: [...files],
    currentObsIdx: 2,
    sliderObsFiles: [...files],
    currentSliderObsIdx: 2,
  };
  return { win, timeline };
}

function makeNwpWindow(overrides = {}) {
  const win = {
    id: "win-auto-nwp",
    isObservation: false,
    model: "ECMWF_HR",
    element: "TMP",
    level: 850,
    period: 24,
    stepLength: 6,
    forecastCycle: "2026121008",
    loadSeq: 1,
    activeGroup: {
      id: "ec-tmp-850",
      name: "ECMWF 850 hPa TMP",
      isObservation: false,
      hasLevel: true,
      layers: [
        {
          id: "contour-tmp",
          type: "contour",
          model: "ECMWF_HR",
          element: "TMP",
          level: 850,
        },
      ],
    },
    ...overrides,
  };
  const timeline = {
    currentMode: "nwp",
    currentStepLength: 6,
    forecastCycles: ["2026121008", "2026120920", "2026120908"],
    currentInitCycle: "2026121008",
    discretePeriods: [0, 6, 12, 18, 24, 30, 36],
    currentPeriodIdx: 4,
  };
  return { win, timeline };
}

describe("Auto-Refresh service & visibility-preserving silent reload", () => {
  beforeEach(() => {
    clearDataCache();
  });

  afterEach(() => {
    clearDataCache();
  });

  test("uses a 1-minute (60,000 ms) polling interval and defaults app.autoRefresh to false", () => {
    expect(AUTO_REFRESH_INTERVAL_MS).toBe(60 * 1000);
    expect(createInitialAppState().autoRefresh).toBe(false);
  });

  test("skips polling when disabled, playing, in History Mode, or tab is hidden", async () => {
    const { win, timeline } = makeObsWindow();
    let fetchCalls = 0;
    let reloadCalls = 0;
    const fetchTreeFn = async () => {
      fetchCalls++;
      return [{ name: "20261210170000.000" }];
    };
    const onReload = async () => { reloadCalls++; };

    const rDisabled = await checkAndAutoRefreshWindow(win, {
      enabled: false,
      timeline,
      fetchTreeFn,
      onReload,
    });
    expect(rDisabled).toEqual({ refreshed: false, reason: "disabled" });

    const rPlaying = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      isPlaying: true,
      timeline,
      fetchTreeFn,
      onReload,
    });
    expect(rPlaying).toEqual({ refreshed: false, reason: "playing" });

    const rHistory = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      historyMode: true,
      timeline,
      fetchTreeFn,
      onReload,
    });
    expect(rHistory).toEqual({ refreshed: false, reason: "history-mode" });

    const rHidden = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      isDocumentHidden: true,
      timeline,
      fetchTreeFn,
      onReload,
    });
    expect(rHidden).toEqual({ refreshed: false, reason: "tab-hidden" });

    expect(fetchCalls).toBe(0);
    expect(reloadCalls).toBe(0);
  });

  test("does NOT auto-advance when user scrubbed backward from the latest observation scan", async () => {
    const { win, timeline } = makeObsWindow();
    // User stepped back from 14:00 (idx 2) to 11:00 (idx 1)
    win.obsTime = "20261210110000.000";
    timeline.currentObsIdx = 1;
    timeline.currentSliderObsIdx = 1;

    expect(isWindowAtLatestScan(win, timeline)).toBe(false);

    let fetchCalls = 0;
    let reloadCalls = 0;
    const res = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      timeline,
      fetchTreeFn: async () => {
        fetchCalls++;
        return [{ name: "20261210170000.000" }];
      },
      onReload: async () => { reloadCalls++; },
    });

    expect(res).toEqual({ refreshed: false, reason: "not-at-latest" });
    expect(fetchCalls).toBe(0);
    expect(reloadCalls).toBe(0);
  });

  test("no-ops silently when catalog has no newer observation file", async () => {
    const { win, timeline } = makeObsWindow();
    let reloadCalls = 0;
    let passedOpts = null;

    const res = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      timeline,
      fetchTreeFn: async (obsPath, limit, opts) => {
        passedOpts = { obsPath, limit, opts };
        return [
          { name: "20261210080000.000" },
          { name: "20261210110000.000" },
          { name: "20261210140000.000" },
        ];
      },
      onReload: async () => { reloadCalls++; },
    });

    expect(passedOpts.obsPath).toBe("SURFACE/PLOT_GLOBAL_3H");
    expect(passedOpts.opts.bypassCache).toBe(true);
    expect(res.refreshed).toBe(false);
    expect(res.reason).toBe("up-to-date");
    expect(reloadCalls).toBe(0);
  });

  test("silently reloads when a newer observation file arrives, preserving stepLength and visibility", async () => {
    const { win, timeline } = makeObsWindow();
    const reloadPayloads = [];

    const res = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      timeline,
      fetchTreeFn: async () => [
        { name: "20261210080000.000" },
        { name: "20261210110000.000" },
        { name: "20261210140000.000" },
        { name: "20261210170000.000" },
      ],
      onReload: async (payload) => { reloadPayloads.push(payload); },
    });

    expect(res.refreshed).toBe(true);
    expect(res.mode).toBe("obs");
    expect(res.latestFile).toBe("20261210170000.000");
    expect(reloadPayloads).toHaveLength(1);
    expect(reloadPayloads[0]).toMatchObject({
      mode: "obs",
      isReload: true,
      preserveStep: true,
      preserveVisibility: true,
      silent: true,
    });
  });

  test("overlay mode (Surface + FY-4B Cloud focused): filters channel prefix and refreshes on new 15m cloud scan", async () => {
    const cloudFiles = [
      "C012_20261210140000.000",
      "C012_20261210141500.000",
      "C012_20261210143000.000",
    ];
    const win = {
      id: "win-overlay-cloud",
      isObservation: true,
      obsTime: cloudFiles[2],
      stepLength: 0.25,
      level: 12,
      loadSeq: 3,
      focusedGroupId: "sat-fy4b",
      _obsTimelinePath: "SATELLITE/FY4B/L1/CHINA/4000M",
      _obsTimeline: {
        path: "SATELLITE/FY4B/L1/CHINA/4000M",
        files: cloudFiles,
        file: cloudFiles[2],
        stepLength: 0.25,
        isUpper: false,
      },
      activeGroup: {
        id: "overlay-merged",
        isOverlay: true,
        isObservation: true,
        focusedGroupId: "sat-fy4b",
        datasetGroups: [
          { id: "surface-plot", name: "Surface", isObservation: true },
          { id: "sat-fy4b", name: "FY-4B IR", isObservation: true, model: "SATELLITE", path: "SATELLITE/FY4B/L1/CHINA/4000M" },
        ],
        layers: [
          { id: "surface-obs", groupId: "surface-plot", type: "station", model: "SURFACE", element: "PLOT_GLOBAL_3H", path: "SURFACE/PLOT_GLOBAL_3H" },
          { id: "fy4b-ir", groupId: "sat-fy4b", type: "contour", model: "SATELLITE", element: "IR", path: "SATELLITE/FY4B/L1/CHINA/4000M", level: 12 },
        ],
      },
    };
    const timeline = {
      currentMode: "obs",
      isUpperAirMode: false,
      currentStepLength: 0.25,
      rawObsFiles: [...cloudFiles],
      obsFiles: [...cloudFiles],
      currentObsIdx: 2,
      sliderObsFiles: [...cloudFiles],
      currentSliderObsIdx: 2,
    };

    const target = resolveObsRefreshTarget(win, timeline);
    expect(target.obsPath).toBe("SATELLITE/FY4B/L1/CHINA/4000M");
    expect(target.level).toBe(12);
    expect(target.channelPrefix).toBe("C012_");
    expect(target.stepLength).toBe(0.25);

    const reloads = [];
    const res = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      timeline,
      fetchTreeFn: async () => [
        { name: "C009_20261210150000.000" }, // different channel -> ignored
        { name: "C012_20261210141500.000" },
        { name: "C012_20261210143000.000" },
        { name: "C012_20261210144500.000" },
      ],
      onReload: async (p) => reloads.push(p),
    });

    expect(res.refreshed).toBe(true);
    expect(res.latestFile).toBe("C012_20261210144500.000");
    expect(reloads[0].preserveStep).toBe(true);
    expect(reloads[0].preserveVisibility).toBe(true);
  });

  test("NWP auto-refresh skips when viewing an older init cycle and reloads only when a newer cycle arrives", async () => {
    const { win, timeline } = makeNwpWindow();

    // Viewing older cycle -> skip
    win.forecastCycle = "2026120920";
    timeline.currentInitCycle = "2026120920";
    expect(isWindowAtLatestScan(win, timeline)).toBe(false);
    const rOld = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      timeline,
      resolveForecastCyclesFn: async () => ["2026121020", "2026121008", "2026120920"],
      onReload: async () => { throw new Error("must not reload older cycle"); },
    });
    expect(rOld).toEqual({ refreshed: false, reason: "not-at-latest" });

    // Back at latest cycle, no newer cycle -> no-op
    win.forecastCycle = "2026121008";
    timeline.currentInitCycle = "2026121008";
    let reloadCount = 0;
    const rSame = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      timeline,
      resolveForecastCyclesFn: async () => ["2026121008", "2026120920"],
      onReload: async () => { reloadCount++; },
    });
    expect(rSame.refreshed).toBe(false);
    expect(rSame.reason).toBe("up-to-date");
    expect(reloadCount).toBe(0);

    // Newer cycle arrives -> silent reload
    const payloads = [];
    const rNew = await checkAndAutoRefreshWindow(win, {
      enabled: true,
      timeline,
      resolveForecastCyclesFn: async () => ["2026121020", "2026121008", "2026120920"],
      onReload: async (p) => payloads.push(p),
    });
    expect(rNew.refreshed).toBe(true);
    expect(rNew.mode).toBe("nwp");
    expect(rNew.latestCycle).toBe("2026121020");
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      mode: "nwp",
      latestCycle: "2026121020",
      preserveStep: true,
      preserveVisibility: true,
      silent: true,
    });
  });

  test("clearAllWeatherLayersFromMap preserves eye-hidden layers & derived contours when resetVisibility=false", () => {
    const fakeMap = {
      getStyle: () => ({ layers: [], sources: {} }),
      getLayer: () => null,
      getSource: () => null,
    };
    const win = { id: "win-vis-preserve", layers: [] };
    clearLayersForWindow(win.id);
    addOrUpdateLayer({
      id: "surface-obs",
      type: "station",
      model: "SURFACE",
      element: "PLOT_GLOBAL_3H",
      visible: true,
      config: { plotScale: 1.25 },
    }, win);
    addOrUpdateLayer({
      id: "contour-surface-mslp",
      type: "contour",
      model: "SURFACE",
      element: "MSLP",
      derivedFrom: "surface-obs",
      visible: false,
      color: "#ffaa00",
      config: { interval: 2.5, showFill: false },
    }, win);
    addOrUpdateLayer({
      id: "image-dust",
      type: "image",
      model: "SATELLITE",
      element: "DUST",
      visible: false,
      opacity: 0.65,
      config: {},
    }, win);

    clearAllWeatherLayersFromMap(fakeMap, win, { resetVisibility: false });

    expect(win.layerSnapshots).toBeArray();
    const stnSnap = win.layerSnapshots.find((s) => s.id === "surface-obs");
    const mslpSnap = win.layerSnapshots.find((s) => s.id === "contour-surface-mslp");
    const imgSnap = win.layerSnapshots.find((s) => s.id === "image-dust");
    expect(stnSnap.visible).toBe(true);
    expect(stnSnap.config.plotScale).toBe(1.25);
    expect(mslpSnap.visible).toBe(false);
    expect(mslpSnap.color).toBe("#ffaa00");
    expect(imgSnap.visible).toBe(false);
    expect(imgSnap.opacity).toBe(0.65);

    expect(win.derivedContourSnapshots).toBeArray();
    const derivedMslp = win.derivedContourSnapshots.find((s) => s.id === "contour-surface-mslp");
    expect(derivedMslp).toBeDefined();
    expect(derivedMslp.visible).toBe(false);
    expect(derivedMslp.config.interval).toBe(2.5);
  });

  test("StatusBar places #btn-toggle-auto-refresh inside .status-bar-center and App forwards preserveVisibility", () => {
    const statusSrc = fs.readFileSync(
      path.resolve(import.meta.dir, "../src/components/StatusBar.svelte"),
      "utf-8"
    );
    const centerStart = statusSrc.indexOf('class="status-bar-center"');
    const rightStart = statusSrc.indexOf('class="status-bar-right"');
    const autoBtnPos = statusSrc.indexOf('id="btn-toggle-auto-refresh"');
    expect(centerStart).toBeGreaterThan(-1);
    expect(rightStart).toBeGreaterThan(centerStart);
    expect(autoBtnPos).toBeGreaterThan(centerStart);
    expect(autoBtnPos).toBeLessThan(rightStart);

    const appSrc = fs.readFileSync(
      path.resolve(import.meta.dir, "../src/App.svelte"),
      "utf-8"
    );
    expect(appSrc).toContain("checkAndAutoRefreshWindow");
    expect(appSrc).toContain("AUTO_REFRESH_INTERVAL_MS");
    expect(appSrc).toContain("preserveVisibility: true");
    expect(appSrc).toContain("{ preserveStep: true }");
  });
});
