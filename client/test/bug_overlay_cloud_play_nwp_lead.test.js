import { describe, test, expect } from "bun:test";
import {
  applyPresetToWindow,
  applyOverlayPresetToWindow,
  setFocusedDatasetGroup,
  getFocusedDatasetGroup,
  stepWindowTimeline,
} from "../src/lib/services/appWorkflow.js";
import { createTimelineState } from "../src/lib/stores/timelineCore.js";
import { getPeriodsForStep } from "../src/lib/stores/timelineMath.js";

const FY4B_CLOUD = {
  id: "preset-fy4b_china_grouped",
  name: "FY-4B Cloud IR",
  isObservation: true,
  hasLevel: true,
  defaultLevel: 12,
  levels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  layers: [
    {
      id: "layer-fy4b_china_grouped",
      type: "contour",
      model: "SATELLITE",
      element: "IR",
      path: "SATELLITE/FY4B/L1/CHINA/4000M",
      level: 12,
    },
  ],
};

const FY2G_CLOUD = {
  id: "preset-fy2g-dust",
  name: "FY-2G Dust RGB",
  isObservation: true,
  hasLevel: false,
  layers: [
    {
      id: "image-dust",
      type: "image",
      model: "SATELLITE",
      element: "DUST",
      path: "SATELLITE/FY2G/L2/DUST",
    },
  ],
};

const NWP_500 = {
  id: "composite-500hpa",
  name: "500 hPa Height + Wind (ECMWF)",
  isObservation: false,
  hasLevel: true,
  defaultLevel: 500,
  levels: [1000, 925, 850, 700, 500, 400, 300, 200, 100],
  layers: [
    {
      id: "hgt",
      type: "contour",
      model: "ECMWF_HR",
      element: "HGT",
      level: 500,
    },
  ],
};

describe("Bugfix: load-overlay mode -> Cloud -> Play/Pause -> Load NWP -> Left/Right lead stepping", () => {
  test("overlaying NWP onto FY-4B Cloud after Play/Pause focuses NWP, clears stale obs loopRange, and allows Left/Right lead stepping", () => {
    const win = { id: "win-overlay-nwp-1", winIdx: 0, period: 24, stepLength: 6 };
    const timelinesMap = { [win.id]: createTimelineState(win.id) };
    const tl = timelinesMap[win.id];

    // 1. Load Cloud (FY-4B)
    applyPresetToWindow(win, FY4B_CLOUD, 12, timelinesMap);
    tl.obsFiles = [
      "C012_20261211120000.000",
      "C012_20261211121500.000",
      "C012_20261211123000.000",
      "C012_20261211124500.000",
      "C012_20261211130000.000",
      "C012_20261211131500.000",
    ];
    tl.currentObsIdx = 5;

    // 2. Simulate Play then Pause on Cloud (leaves loopRange.active = true with obs indices 0..5)
    tl.loopRange = { active: true, mode: "obs", start: 0, end: 5 };

    // 3. Load NWP in overlay mode
    applyOverlayPresetToWindow(win, NWP_500, 500, timelinesMap);

    // Focused group must switch to NWP and timeline mode must switch to "nwp" with cleared loopRange
    expect(getFocusedDatasetGroup(win)?.id).toBe("composite-500hpa");
    expect(win.isObservation).toBe(false);
    expect(win.activeGroup.isObservation).toBe(false);
    expect(win.level).toBe(500);
    expect(tl.currentMode).toBe("nwp");
    expect(tl.loopRange.active).toBe(false);

    // Populate NWP periods (as App.svelte handleLoadData now does for overlay Obs -> NWP)
    tl.currentInitCycle = "2026121108";
    tl.currentStepLength = 6;
    tl.discretePeriods = getPeriodsForStep(6);
    tl.currentPeriodIdx = tl.discretePeriods.indexOf(24);

    // 4. Left / Right arrow key stepping must smoothly move across leads
    const r1 = stepWindowTimeline(tl, 1);
    expect(r1).toMatchObject({ isObs: false, period: 30 });
    const r2 = stepWindowTimeline(tl, 1);
    expect(r2).toMatchObject({ isObs: false, period: 36 });
    const l1 = stepWindowTimeline(tl, -1);
    expect(l1).toMatchObject({ isObs: false, period: 30 });
    const l2 = stepWindowTimeline(tl, -1);
    expect(l2).toMatchObject({ isObs: false, period: 24 });
  });

  test("overlaying NWP onto level-less FY-2G Cloud also switches win.isObservation=false and tl.currentMode='nwp'", () => {
    const win = { id: "win-overlay-nwp-2", winIdx: 0, period: 24, stepLength: 6 };
    const timelinesMap = { [win.id]: createTimelineState(win.id) };
    const tl = timelinesMap[win.id];

    applyPresetToWindow(win, FY2G_CLOUD, null, timelinesMap);
    tl.loopRange = { active: true, start: 0, end: 7 };

    applyOverlayPresetToWindow(win, NWP_500, 500, timelinesMap);

    expect(getFocusedDatasetGroup(win)?.id).toBe("composite-500hpa");
    expect(win.isObservation).toBe(false);
    expect(win.activeGroup.isObservation).toBe(false);
    expect(tl.currentMode).toBe("nwp");
    expect(tl.loopRange.active).toBe(false);
  });

  test("stepWindowTimeline is resilient to stale cross-mode or degenerate loopRange and honors disabledPeriods", () => {
    const tl = createTimelineState("win-resilient");
    tl.currentMode = "nwp";
    tl.currentInitCycle = "2026121108";
    tl.currentStepLength = 6;
    tl.discretePeriods = [0, 6, 12, 18, 24, 30, 36];
    tl.currentPeriodIdx = 4; // 24h

    // Case A: stale obs-tagged loopRange (0..7) must be ignored in nwp mode
    tl.loopRange = { active: true, mode: "obs", start: 0, end: 7 };
    expect(stepWindowTimeline(tl, 1)?.period).toBe(30);
    expect(stepWindowTimeline(tl, -1)?.period).toBe(24);

    // Case B: untagged degenerate loopRange matching only 1 period (0..5 -> only p=0) must not trap user at 0h
    tl.loopRange = { active: true, start: 0, end: 5 };
    expect(stepWindowTimeline(tl, 1)?.period).toBe(30);
    expect(stepWindowTimeline(tl, 1)?.period).toBe(36);

    // Case C: valid NWP loopRange [0..24] with Rain12 disabledPeriods=[0, 6] skips disabled periods
    tl.disabledPeriods = [0, 6];
    tl.currentPeriodIdx = 2; // 12h
    tl.loopRange = { active: true, mode: "nwp", start: 0, end: 24 };
    expect(stepWindowTimeline(tl, 1)?.period).toBe(18);
    expect(stepWindowTimeline(tl, 1)?.period).toBe(24);
    expect(stepWindowTimeline(tl, 1)?.period).toBe(12); // wraps cleanly to 12, skipping 0 and 6!
    expect(stepWindowTimeline(tl, -1)?.period).toBe(24);
  });

  test("focusing between Cloud (obs) and NWP (nwp) in overlay mode clears cross-mode loopRange", () => {
    const win = { id: "win-focus-loop", winIdx: 0, period: 24, stepLength: 6 };
    const timelinesMap = { [win.id]: createTimelineState(win.id) };
    const tl = timelinesMap[win.id];

    applyPresetToWindow(win, FY4B_CLOUD, 12, timelinesMap);
    applyOverlayPresetToWindow(win, NWP_500, 500, timelinesMap);
    tl.loopRange = { active: true, mode: "nwp", start: 12, end: 48 };

    // Focus Cloud -> loopRange cleared
    setFocusedDatasetGroup(win, FY4B_CLOUD.id, tl);
    expect(win.isObservation).toBe(true);
    expect(tl.loopRange.active).toBe(false);

    // Activate obs loopRange then focus NWP -> loopRange cleared
    tl.loopRange = { active: true, mode: "obs", start: 0, end: 5 };
    setFocusedDatasetGroup(win, NWP_500.id, tl);
    expect(win.isObservation).toBe(false);
    expect(tl.loopRange.active).toBe(false);
  });
});
