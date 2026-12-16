import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clearDataCache, fetchBinary } from "../src/api/apiClient.js";
import { loadWeatherField, decodeBinaryGridResponse } from "../src/services/weatherLoader.js";

const SRC_ROOT = join(import.meta.dir, "..", "src");

function makeBinaryGridBuffer({
  slon = 70,
  elon = 140,
  slat = 55,
  elat = 15,
  nlon = 4,
  nlat = 3,
  zMin = 210.5,
  zMax = 295.25,
  values = null,
} = {}) {
  const count = nlon * nlat;
  const buf = new ArrayBuffer(32 + count * 4);
  const view = new DataView(buf);
  view.setFloat32(0, slon, true);
  view.setFloat32(4, elon, true);
  view.setFloat32(8, slat, true);
  view.setFloat32(12, elat, true);
  view.setInt32(16, nlon, true);
  view.setInt32(20, nlat, true);
  view.setFloat32(24, zMin, true);
  view.setFloat32(28, zMax, true);
  const floats = new Float32Array(buf, 32, count);
  for (let i = 0; i < count; i++) {
    floats[i] = values ? values[i] : 220 + i * 5;
  }
  return buf;
}

function makeMockMap() {
  return {
    getSource: () => null,
    addSource: () => {},
    getLayer: () => null,
    addLayer: () => {},
    removeLayer: () => {},
    removeSource: () => {},
    setLayoutProperty: () => {},
    setPaintProperty: () => {},
    isStyleLoaded: () => true,
    on: () => {},
    off: () => {},
    getBounds: () => ({ toArray: () => [[70, 15], [140, 55]] }),
  };
}

describe("Cloud keyboard step speed fixes", () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    clearDataCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    clearDataCache();
  });

  it("1. ObsTimeScrubber and MultiTrackTimeline stop ArrowLeft/ArrowRight propagation so window handler does not double-fire", () => {
    const scrubberSrc = readFileSync(join(SRC_ROOT, "components/timeline/ObsTimeScrubber.svelte"), "utf8");
    const scrubberFn = scrubberSrc.slice(
      scrubberSrc.indexOf("function handleTrackKeyDown"),
      scrubberSrc.indexOf("function getRangeLabel")
    );
    expect(scrubberFn).toContain("e.preventDefault();");
    expect(scrubberFn).toContain("e.stopPropagation();");

    const multiSrc = readFileSync(join(SRC_ROOT, "components/timeline/MultiTrackTimeline.svelte"), "utf8");
    const multiFn = multiSrc.slice(
      multiSrc.indexOf("function handleTracksKeyDown"),
      multiSrc.indexOf("function handleSampleClick")
    );
    expect(multiFn).toContain('e.key === "ArrowLeft"');
    expect(multiFn).toContain('e.key === "ArrowRight"');
    const stopCount = (multiFn.match(/e\.stopPropagation\(\);/g) || []).length;
    expect(stopCount).toBeGreaterThanOrEqual(2);

    const appSrc = readFileSync(join(SRC_ROOT, "App.svelte"), "utf8");
    const keydownChunk = appSrc.slice(
      appSrc.indexOf("} else if (isLeft) {"),
      appSrc.indexOf("} else if (isUp) {")
    );
    expect(keydownChunk).toContain("playback.isPlaying");
    expect(keydownChunk).toContain("playback.isPlaying = false");
  });

  it("2. decodeBinaryGridResponse accurately decodes Go EncodeBinaryStream header and Float32 payload", () => {
    const buf = makeBinaryGridBuffer({
      slon: 70,
      elon: 130,
      slat: 50,
      elat: 20,
      nlon: 4,
      nlat: 3,
      zMin: 215,
      zMax: 300,
    });
    const decoded = decodeBinaryGridResponse(buf);
    expect(decoded).not.toBeNull();
    expect(decoded.header.start_lon).toBeCloseTo(70, 4);
    expect(decoded.header.end_lon).toBeCloseTo(130, 4);
    expect(decoded.header.start_lat).toBeCloseTo(50, 4);
    expect(decoded.header.end_lat).toBeCloseTo(20, 4);
    expect(decoded.header.n_lon).toBe(4);
    expect(decoded.header.n_lat).toBe(3);
    expect(decoded.header.d_lon).toBeCloseTo(20, 4);
    expect(decoded.header.d_lat).toBeCloseTo(-15, 4);
    expect(decoded.values).toBeInstanceOf(Float32Array);
    expect(decoded.values.length).toBe(12);
    expect(decoded.values[0]).toBe(220);
    expect(decoded.values[11]).toBe(275);
    expect(decoded.stats.min).toBeCloseTo(215, 4);
    expect(decoded.stats.max).toBeCloseTo(300, 4);

    // Invalid / truncated buffers return null safely
    expect(decodeBinaryGridResponse(null)).toBeNull();
    expect(decodeBinaryGridResponse(new ArrayBuffer(16))).toBeNull();
    expect(decodeBinaryGridResponse(buf.slice(0, 40))).toBeNull();
  });

  it("3. fetchBinary forwards AbortSignal and rejects with AbortError when cancelled", async () => {
    const controller = new AbortController();
    let receivedSignal = null;

    global.fetch = (url, opts = {}) => {
      receivedSignal = opts.signal;
      return new Promise((_, reject) => {
        opts.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    };

    const req = fetchBinary("/api/data/grid/binary", { path: "SATELLITE/FY4B/L1/CHINA", file: "C012_20261216080000_FY4B.AWX" }, { signal: controller.signal });
    expect(receivedSignal).toBe(controller.signal);
    controller.abort();
    await expect(req).rejects.toMatchObject({ name: "AbortError" });
  });

  it("4. Raster-only FY-4B cloud prefers /api/data/grid/binary and falls back cleanly to JSON /api/data/grid", async () => {
    const map = makeMockMap();
    const fetchedUrls = [];
    const binBuf = makeBinaryGridBuffer();

    global.fetch = async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes("/api/data/grid/binary")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => binBuf.slice(0),
        };
      }
      throw new Error(`Unexpected non-binary fetch: ${url}`);
    };

    const sampleTimes = ["C012_20261216074500_FY4B.AWX", "C012_20261216080000_FY4B.AWX"];
    const win = {
      id: "win-cloud-bin",
      isObservation: true,
      obsTime: "C012_20261216080000_FY4B.AWX",
      _obsTimeline: { files: sampleTimes, currentIdx: 1 },
      level: 12,
      layers: [],
    };

    await loadWeatherField(
      map,
      "SATELLITE",
      "FY4B/L1/CHINA",
      12,
      0,
      {
        id: "contour-fy4b",
        path: "SATELLITE/FY4B/L1/CHINA",
        isObservation: true,
        showRaster: true,
        showFill: false,
        showLine: false,
        skipPrefetch: true,
        sampleTimes: ["C012_20261216074500_FY4B.AWX", "C012_20261216080000_FY4B.AWX"],
        obsFile: "C012_20261216080000_FY4B.AWX",
      },
      win,
      true
    );

    expect(fetchedUrls.some((u) => u.includes("/api/data/grid/binary"))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes("/api/data/grid?") && !u.includes("/binary"))).toBe(false);
    expect(win.gridData?.values).toBeInstanceOf(Float32Array);

    // Now test transparent fallback when binary endpoint returns 404
    clearDataCache();
    fetchedUrls.length = 0;
    global.fetch = async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes("/api/data/grid/binary")) {
        return { ok: false, status: 404, statusText: "Not Found" };
      }
      if (String(url).includes("/api/data/grid")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            header: { start_lon: 70, end_lon: 140, start_lat: 55, end_lat: 15, d_lon: 23.33, d_lat: -20, n_lon: 4, n_lat: 3 },
            values: [220, 225, 230, 235, 240, 245, 250, 255, 260, 265, 270, 275],
            stats: { min: 220, max: 275 },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    await loadWeatherField(
      map,
      "SATELLITE",
      "FY4B/L1/CHINA",
      12,
      0,
      {
        id: "contour-fy4b",
        path: "SATELLITE/FY4B/L1/CHINA",
        isObservation: true,
        showRaster: true,
        showFill: false,
        showLine: false,
        skipPrefetch: true,
        sampleTimes: ["C012_20261216074500_FY4B.AWX", "C012_20261216080000_FY4B.AWX"],
        obsFile: "C012_20261216074500_FY4B.AWX",
      },
      win,
      true
    );

    expect(fetchedUrls.some((u) => u.includes("/api/data/grid/binary"))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes("/api/data/grid?"))).toBe(true);
    expect(win.gridData?.stats?.min).toBe(220);
  });

  it("5. Rapid consecutive cloud loads abort the superseded in-flight fetch cleanly", async () => {
    const map = makeMockMap();
    const binBuf = makeBinaryGridBuffer();
    const capturedSignals = [];

    global.fetch = (url, opts = {}) => {
      capturedSignals.push({ url: String(url), signal: opts.signal });
      if (String(url).includes("080000")) {
        // Keep first request hanging until aborted
        return new Promise((_, reject) => {
          opts.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: async () => binBuf.slice(0),
      });
    };

    const sampleTimes = [
      "C012_20261216074500_FY4B.AWX",
      "C012_20261216080000_FY4B.AWX",
    ];
    const win = {
      id: "win-cloud-abort",
      isObservation: true,
      _obsTimeline: { files: sampleTimes, currentIdx: 1 },
      level: 12,
      loadSeq: 1,
      layers: [],
    };

    const firstLoad = loadWeatherField(
      map,
      "SATELLITE",
      "FY4B/L1/CHINA",
      12,
      0,
      {
        id: "contour-fy4b",
        path: "SATELLITE/FY4B/L1/CHINA",
        isObservation: true,
        showRaster: true,
        showFill: false,
        showLine: false,
        skipPrefetch: true,
        sampleTimes,
        obsFile: "C012_20261216080000_FY4B.AWX",
      },
      win,
      true,
      1
    );

    // Yield once so first load enters fetch
    await Promise.resolve();
    expect(capturedSignals.length).toBe(1);
    expect(capturedSignals[0].signal.aborted).toBe(false);

    // Second keyboard step arrives immediately
    win.loadSeq = 2;
    const secondLoad = loadWeatherField(
      map,
      "SATELLITE",
      "FY4B/L1/CHINA",
      12,
      0,
      {
        id: "contour-fy4b",
        path: "SATELLITE/FY4B/L1/CHINA",
        isObservation: true,
        showRaster: true,
        showFill: false,
        showLine: false,
        skipPrefetch: true,
        sampleTimes,
        obsFile: "C012_20261216074500_FY4B.AWX",
      },
      win,
      true,
      2
    );

    await Promise.all([firstLoad, secondLoad]);
    expect(capturedSignals[0].signal.aborted).toBe(true);
    expect(capturedSignals[1].signal.aborted).toBe(false);
  });

  it("6. presetLoader passes skipPrefetch: true so keyboard win.prefetchDirections is not wiped before loadPresetGroup schedules prefetch", async () => {
    const presetSrc = readFileSync(join(SRC_ROOT, "services/presetLoader.js"), "utf8");
    const callChunk = presetSrc.slice(
      presetSrc.indexOf("await loadWeatherField(map, layer.model"),
      presetSrc.indexOf("const liveFieldLayer = getLayerById(layer.id, win);")
    );
    expect(callChunk).toContain("skipPrefetch: true");

    const map = makeMockMap();
    const binBuf = makeBinaryGridBuffer();
    global.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => binBuf.slice(0),
    });

    const sampleTimes = ["C012_20261216074500_FY4B.AWX", "C012_20261216080000_FY4B.AWX"];
    const win = {
      id: "win-cloud-dir",
      isObservation: true,
      _obsTimeline: { files: sampleTimes, currentIdx: 1 },
      level: 12,
      prefetchDirections: ["prev"],
      layers: [],
    };

    await loadWeatherField(
      map,
      "SATELLITE",
      "FY4B/L1/CHINA",
      12,
      0,
      {
        id: "contour-fy4b",
        path: "SATELLITE/FY4B/L1/CHINA",
        isObservation: true,
        showRaster: true,
        showFill: false,
        showLine: false,
        skipPrefetch: true,
        sampleTimes: ["C012_20261216074500_FY4B.AWX", "C012_20261216080000_FY4B.AWX"],
        obsFile: "C012_20261216074500_FY4B.AWX",
      },
      win,
      true
    );

    // Must remain intact for loadPresetGroup's single schedulePrefetch() call
    expect(win.prefetchDirections).toEqual(["prev"]);
  });
});
