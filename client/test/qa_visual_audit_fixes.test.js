import { describe, expect, test } from "bun:test";
import { getPaletteBandsAndTicks } from "../src/utils/colormaps.js";
import { syncSliderObsFiles, createTimelineState } from "../src/lib/stores/timelineCore.js";
import { buildLegendItems, updateLegend, clearLegends } from "../src/lib/stores/legendCore.js";
import { addOrUpdateLayer, clearLayersForWindow } from "../src/lib/stores/layersCore.js";
import { drawWindBarbCanvas } from "../src/layers/station/stationSymbols.js";
import { getPlotTokens } from "../src/map/themeTokens.js";
import { buildBaseConfig } from "../src/ui/layers/layerDefaults.js";

describe("Live Visual Audit Fixes", () => {
  test("dense 22-stop rain palette suppresses colliding right-end tick labels (no 15000 mm overlap)", () => {
    const stops = [
      0.1, 1, 2, 4, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 150, 200,
    ].map((val) => ({ val, color: [100, 150, 200, 255] }));

    const { ticks } = getPaletteBandsAndTicks(stops, "RAIN12", { unit: "mm" });
    const shown = ticks.filter((t) => t.showLabel);
    expect(shown.length).toBeGreaterThanOrEqual(3);
    expect(shown[0].value).toBe(0.1);
    expect(shown[shown.length - 1].value).toBe(200);
    expect(shown[shown.length - 1].isLast).toBe(true);

    // Adjacent visible labels must maintain >= 9.5% spacing so text never overlaps
    for (let i = 1; i < shown.length; i++) {
      expect(shown[i].percent - shown[i - 1].percent).toBeGreaterThanOrEqual(9.5);
    }
    // Specifically verify 150 is suppressed right next to "200 mm"
    const tick150 = ticks.find((t) => t.value === 150);
    expect(tick150.showLabel).toBe(false);
  });

  test("RH legend suppresses tightly crowded 90 label next to 100 %", () => {
    const rhStops = [0, 45, 60, 70, 80, 90, 100].map((val) => ({ val, color: [100, 150, 200, 255] }));
    const { ticks } = getPaletteBandsAndTicks(rhStops, "RH", { unit: "%" });
    const tick90 = ticks.find((t) => t.value === 90);
    const tick100 = ticks.find((t) => t.value === 100);
    expect(tick100.showLabel).toBe(true);
    expect(tick90.showLabel).toBe(false);
  });

  test("syncSliderObsFiles auto-widens 12h upper-air default 6h window when only 1 scan fits", () => {
    const tl = createTimelineState("win-upper-test", {
      currentMode: "obs",
      isUpperAirMode: true,
      currentStepLength: 12,
      obsRangeHours: 6,
      rawObsFiles: [
        "20261209080000.000",
        "20261209200000.000",
        "20261210080000.000",
        "20261210200000.000",
        "20261211080000.000",
        "20261211200000.000",
      ],
      obsFiles: ["20261211080000.000", "20261211200000.000"],
      currentObsIdx: 1,
    });
    const list = syncSliderObsFiles(tl);
    expect(tl.obsRangeHours).toBe(0);
    expect(list.length).toBe(6);
  });

  test("buildLegendItems uses live window forecast cursor instead of stale cached layer.resolved", () => {
    const winId = "win-legend-live-test";
    clearLayersForWindow(winId);
    clearLegends(winId);
    const win = {
      id: winId,
      winIdx: 0,
      isObservation: false,
      forecastCycle: "26121108",
      period: 84,
    };
    addOrUpdateLayer({
      id: "rain12-ec",
      name: "Rain12 ECMWF_HR",
      type: "contour",
      element: "RAIN12",
      model: "ECMWF_HR",
      forecastCycle: "26121108",
      cycle: "26121108",
      period: 84,
      resolved: {
        actualTimeZ: "08:00Z",
        ageStr: "±0m",
        status: "current",
        statusIcon: "●",
        statusText: "Current",
      },
    }, winId);
    updateLegend("RAIN12", "RAIN", 0, 50, win, { layerId: "rain12-ec", name: "Rain12 ECMWF_HR" });
    const items = buildLegendItems(win);
    expect(items.length).toBe(1);
    // 26121108 + 84h = 2026-12-14 20:00 -> "20:00Z", NOT stale "08:00Z"
    expect(items[0].resolvedTimeZ).toBe("20:00Z");
    clearLayersForWindow(winId);
    clearLegends(winId);
  });

  test("station wind barb anchors to dot when showCloud is off and uses sleeker proportions", () => {
    const moveTos = [];
    const lineTos = [];
    let lw = 0;
    const ctx = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      moveTo: (x, y) => moveTos.push([x, y]),
      lineTo: (x, y) => lineTos.push([x, y]),
      closePath: () => {},
      fill: () => {},
      stroke: () => {},
      set strokeStyle(_) {},
      set fillStyle(_) {},
      set lineWidth(v) { lw = v; },
      set lineCap(_) {},
      set lineJoin(_) {},
    };

    // North wind (0 deg -> angleRad = -pi/2 -> staff goes straight up: yStart = cy - startRadius, yEnd = cy - 32)
    drawWindBarbCanvas(ctx, 100, 100, 10, 0, 1.0, "#fff", "dark", false);
    expect(Math.round(100 - moveTos[0][1])).toBe(3);
    expect(Math.round(100 - lineTos[0][1])).toBe(32);
    expect(lw).toBeCloseTo(1.7, 2);

    moveTos.length = 0;
    lineTos.length = 0;
    drawWindBarbCanvas(ctx, 100, 100, 10, 0, 1.0, "#fff", "dark", true);
    expect(Math.round(100 - moveTos[0][1])).toBe(8);
    expect(Math.round(100 - lineTos[0][1])).toBe(32);
  });

  test("buildBaseConfig preserves plotScale for surface and upper-air station layers", () => {
    const surfCfg = buildBaseConfig({ type: "station", model: "SURFACE", config: { plotScale: 1.25 } });
    expect(surfCfg.plotScale).toBe(1.25);
    const upperCfg = buildBaseConfig({ type: "station", model: "UPPER_AIR", level: 500 });
    expect(upperCfg.plotScale).toBe(1.0);
  });
});
