import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { computeScrubberTimelineMeta, MAX_OVERLAY_HOLD_AGE_MINUTES } from "../src/ui/timeline/timelineMath.js";
import { loadWeatherField } from "../src/services/weatherLoader.js";
import { getLayerById, clearLayersForWindow } from "../src/lib/stores/layersCore.js";
import { clearDataCache } from "../src/api/apiClient.js";
import { parseTimestamp } from "../src/utils/timeResolver.js";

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
    on: () => {},
    off: () => {},
    once: () => {},
  };
}

describe("24h Overlay Hold Cap & Gap-Compressed Observation Scrubber", () => {
  let origFetch;
  let fetchedGridFiles;

  beforeEach(() => {
    clearDataCache();
    fetchedGridFiles = [];
    origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/data/grid")) {
        const m = u.match(/file=([^&]+)/);
        if (m) fetchedGridFiles.push(decodeURIComponent(m[1]));
        return new Response(JSON.stringify({
          header: { start_lon: 70, end_lon: 140, start_lat: 15, end_lat: 55, n_lon: 4, n_lat: 4, d_lon: 20, d_lat: 12 },
          values: new Array(16).fill(250),
          stats: { min: 220, max: 290 },
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    };
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearDataCache();
  });

  test("overlaid cloud layer marks No Data (missing) when >24h gap (-1265h) and restores when scrubbing back", async () => {
    expect(MAX_OVERLAY_HOLD_AGE_MINUTES).toBe(1440);
    const map = createMockMap();
    const winId = "win-overlay-gap-cap";
    clearLayersForWindow(winId);

    const cloudFiles = [
      "C012_20261013023000_FY4B.AWX",
      "C012_20261013030000_FY4B.AWX",
      "C012_20261204231500_FY4B.AWX",
      "C012_20261211180000_FY4B.AWX",
      "C012_20261211200000_FY4B.AWX",
    ];
    const win = {
      id: winId,
      winIdx: 0,
      isObservation: true,
      obsTime: "20261211200000.000",
      wallClockCursor: parseTimestamp("20261211200000.000"),
      activeGroup: { id: "upper+cloud", isOverlay: true, focusedGroupId: "upper" },
      loadSeq: 1,
    };

    // 1. Valid recent time -> loads cleanly
    await loadWeatherField(map, "SATELLITE", "FY4B", 12, 0, {
      id: "fy4b-c012",
      groupId: "cloud",
      name: "FY-4B CHINA (Ch12)",
      path: "SATELLITE/FY4B/L1/CHINA",
      isObservation: true,
      isOverlay: true,
      isFocusedLayer: false,
      policy: "hold",
      sampleTimes: cloudFiles,
      showFill: false,
      showLine: false,
      showRaster: true,
    }, win, true, 1);

    let layer = getLayerById("fy4b-c012", winId);
    expect(layer.status).toBe("current");
    expect(layer.file).toBe("C012_20261211200000_FY4B.AWX");
    expect(fetchedGridFiles.length).toBe(1);

    // 2. Scrub left into the 1265h gap (2026-12-04 20:00 -> latest <= cursor is 2026-10-13 03:00 = -1265h)
    fetchedGridFiles.length = 0;
    win.obsTime = "20261204200000.000";
    win.wallClockCursor = parseTimestamp("20261204200000.000");
    win.loadSeq = 2;

    await loadWeatherField(map, "SATELLITE", "FY4B", 12, 0, {
      id: "fy4b-c012",
      groupId: "cloud",
      name: "FY-4B CHINA (Ch12)",
      path: "SATELLITE/FY4B/L1/CHINA",
      isObservation: true,
      isOverlay: true,
      isFocusedLayer: false,
      policy: "hold",
      sampleTimes: cloudFiles,
      showFill: false,
      showLine: false,
      showRaster: true,
    }, win, true, 2);

    layer = getLayerById("fy4b-c012", winId);
    expect(layer.status).toBe("missing");
    expect(layer.isHardStale).toBe(false);
    expect(layer.file).toBeNull();
    expect(layer.visible).toBe(true);
    expect(layer.sampleTimes.length).toBe(5);
    // Must not waste network fetching a 52-day-old file
    expect(fetchedGridFiles.length).toBe(0);

    // 3. Scrub back right into valid December data (2026-12-11 18:00) -> restores automatically!
    win.obsTime = "20261211180000.000";
    win.wallClockCursor = parseTimestamp("20261211180000.000");
    win.loadSeq = 3;

    await loadWeatherField(map, "SATELLITE", "FY4B", 12, 0, {
      id: "fy4b-c012",
      groupId: "cloud",
      name: "FY-4B CHINA (Ch12)",
      path: "SATELLITE/FY4B/L1/CHINA",
      isObservation: true,
      isOverlay: true,
      isFocusedLayer: false,
      policy: "hold",
      sampleTimes: cloudFiles,
      showFill: false,
      showLine: false,
      showRaster: true,
    }, win, true, 3);

    layer = getLayerById("fy4b-c012", winId);
    expect(layer.status).toBe("current");
    expect(layer.file).toBe("C012_20261211180000_FY4B.AWX");
    expect(fetchedGridFiles.length).toBe(1);

    // 4. Within 24h cap (e.g. 2026-12-05 15:00 vs 2026-12-04 23:15 = -15.75h <= 24h) -> still holds & renders!
    fetchedGridFiles.length = 0;
    win.obsTime = "20261205150000.000";
    win.wallClockCursor = parseTimestamp("20261205150000.000");
    win.loadSeq = 4;

    await loadWeatherField(map, "SATELLITE", "FY4B", 12, 0, {
      id: "fy4b-c012",
      groupId: "cloud",
      name: "FY-4B CHINA (Ch12)",
      path: "SATELLITE/FY4B/L1/CHINA",
      isObservation: true,
      isOverlay: true,
      isFocusedLayer: false,
      policy: "hold",
      sampleTimes: cloudFiles,
      showFill: false,
      showLine: false,
      showRaster: true,
    }, win, true, 4);

    layer = getLayerById("fy4b-c012", winId);
    expect(layer.status).not.toBe("missing");
    expect(layer.file).toBe("C012_20261204231500_FY4B.AWX");
    clearLayersForWindow(winId);
  });

  test("computeScrubberTimelineMeta keeps continuous timelines linear with zero gaps", () => {
    const files = [
      "C012_20261211180000_FY4B.AWX",
      "C012_20261211181500_FY4B.AWX",
      "C012_20261211183000_FY4B.AWX",
      "C012_20261211190000_FY4B.AWX",
    ];
    const meta = computeScrubberTimelineMeta(files);
    expect(meta.usesTime).toBe(true);
    expect(meta.gaps.length).toBe(0);
    expect(meta.positions[0]).toBe(0);
    expect(meta.positions[1]).toBeCloseTo(25, 3);
    expect(meta.positions[2]).toBeCloseTo(50, 3);
    expect(meta.positions[3]).toBe(100);
  });

  test("computeScrubberTimelineMeta compresses 1268h archive gap so recent December scans keep >90% of slider width", () => {
    const files = [
      "C012_20261013023000_FY4B.AWX",
      "C012_20261013024500_FY4B.AWX",
      "C012_20261013030000_FY4B.AWX",
    ];
    // Add 7 days of hourly December scans (12/05 00:00 .. 12/11 23:00)
    const startDec = Date.UTC(2026, 11, 5, 0, 0, 0);
    for (let h = 0; h < 168; h++) {
      const d = new Date(startDec + h * 3600000);
      const pad = (n) => String(n).padStart(2, "0");
      files.push(`C012_${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}0000_FY4B.AWX`);
    }

    const meta = computeScrubberTimelineMeta(files);
    expect(meta.usesTime).toBe(true);
    expect(meta.gaps.length).toBe(1);
    expect(meta.gaps[0].hours).toBeGreaterThan(1200);
    // Index 3 is the start of December scans; it must begin near the left (~5-6%),
    // leaving >90% of the slider bar for the real December history instead of squishing it into 11%
    expect(meta.positions[3]).toBeLessThan(10);
    expect(meta.positions[files.length - 1]).toBe(100);
  });
});
