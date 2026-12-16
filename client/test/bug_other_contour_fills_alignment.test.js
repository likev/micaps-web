import { describe, it, expect, afterEach } from "bun:test";
import { renderContourLayers } from "../src/layers/contourLayer.js";
import { analyzeAndRenderSoundingElementContour } from "../src/layers/soundingAnalysis.js";
import { analyzeKinematicContours } from "../src/layers/analysis/kinematicContours.js";
import {
  DEFAULT_COLORMAPS,
  COLORMAPS,
  setColormaps,
  getHexColor,
  getPaletteBandsAndTicks,
  resolveContourExtend,
  isDiscreteCategoricalElement,
} from "../src/utils/colormaps.js";

function makeMockMap() {
  const sources = new Map();
  const layers = new Map();
  return {
    getSource: (id) => sources.get(id) || null,
    addSource: (id, s) => sources.set(id, { ...s, setData(d) { this.data = d; } }),
    getLayer: (id) => layers.get(id) || null,
    addLayer: (l) => layers.set(l.id, l),
    setLayoutProperty: () => {},
    setPaintProperty: () => {},
    isStyleLoaded: () => true,
    on: () => {},
    off: () => {},
    getBounds: () => ({ toArray: () => [[100, 20], [130, 42]] }),
    _sources: sources,
  };
}

function makePeakGrid(peakVal, minVal = 0) {
  const nLon = 10, nLat = 10;
  const values = new Float32Array(nLon * nLat);
  let gMin = Infinity, gMax = -Infinity;
  for (let r = 0; r < nLat; r++) {
    for (let c = 0; c < nLon; c++) {
      const d = Math.hypot(c - 5, r - 5);
      const v = minVal + (peakVal - minVal) * Math.exp(-(d * d) / 4);
      values[r * nLon + c] = v;
      if (v < gMin) gMin = v;
      if (v > gMax) gMax = v;
    }
  }
  return {
    header: { start_lon: 110, end_lon: 119, start_lat: 25, end_lat: 34, n_lon: nLon, n_lat: nLat, d_lon: 1, d_lat: 1 },
    values,
    stats: { min: gMin, max: gMax },
  };
}

describe("Other contour fills alignment, extend, and custom palette fixes", () => {
  const savedColormaps = { ...COLORMAPS };

  afterEach(() => {
    setColormaps(savedColormaps);
  });

  it("1. resolveContourExtend chooses 'max' for one-sided thresholded fields and 'both' for bipolar/full-range fields", () => {
    for (const el of ["RAIN6", "RH", "WIND", "RADAR", "MCR", "CAPE", "VIL", "ECHO_TOP", "DTD", "QPE", "PRECIP_TYPE"]) {
      expect(resolveContourExtend(el)).toBe("max");
    }
    for (const el of ["TMP", "TD", "HGT", "SLP", "VOR", "DIV", "T_VAR", "SLP_VAR"]) {
      expect(resolveContourExtend(el)).toBe("both");
    }
  });

  it("2. Discrete categorical palettes (RADAR, PRECIP_TYPE, HAZARDS, QPE) use exact stop colors with zero midpoint blending", () => {
    expect(isDiscreteCategoricalElement("RADAR")).toBe(true);
    expect(isDiscreteCategoricalElement("MCR")).toBe(true);
    expect(isDiscreteCategoricalElement("PRECIP_TYPE")).toBe(true);
    expect(isDiscreteCategoricalElement("HAZARDS")).toBe(true);
    expect(isDiscreteCategoricalElement("TMP")).toBe(false);

    // RADAR: 0->alpha 0, 25->(0,215,0), 30->(0,150,0), 35->(255,255,0), 50->(255,0,0)
    expect(getHexColor(0, "RADAR")).toBe("rgba(0,0,0,0)");
    expect(getHexColor(27.5, "RADAR")).toBe("rgb(0,215,0)");
    expect(getHexColor(37.5, "RADAR")).toBe("rgb(255,255,0)");
    expect(getHexColor(52.5, "RADAR")).toBe("rgb(255,0,0)");
  });

  it("3. Non-rain contour fills extend past outermost thresholds (no hollow cores) while keeping sub-threshold areas unfilled", () => {
    // Supersaturated RH (peak 103%, base 30%): must fill >100% core, must NOT fill <50%
    const rhMap = makeMockMap();
    renderContourLayers(rhMap, makePeakGrid(103, 30), "RH", {
      layerId: "contour-rh",
      showFill: true,
      showLine: false,
      smooth: false,
    });
    const rhLevels = rhMap._sources.get("contour-rh-isoband-source").data.features.map((f) => f.properties.level);
    expect(rhLevels[0][0]).toBe(50); // <50% stays unfilled
    expect(rhLevels[rhLevels.length - 1][0]).toBe(100);
    expect(rhLevels[rhLevels.length - 1][1]).toBeGreaterThan(100); // >100% core filled

    // Jet core WIND (peak 52 m/s, base 1 m/s): must fill >40 m/s core, must NOT fill <4 m/s
    const windMap = makeMockMap();
    renderContourLayers(windMap, makePeakGrid(52, 1), "WIND", {
      layerId: "contour-wind",
      showFill: true,
      showLine: false,
      smooth: false,
    });
    const windLevels = windMap._sources.get("contour-wind-isoband-source").data.features.map((f) => f.properties.level);
    expect(windLevels[0][0]).toBe(4);
    expect(windLevels[windLevels.length - 1][0]).toBe(40);
    expect(windLevels[windLevels.length - 1][1]).toBeGreaterThan(40);

    // Bipolar VOR (-28 to +28): must extend BOTH below -20 and above +20
    const vorMap = makeMockMap();
    renderContourLayers(vorMap, makePeakGrid(28, -28), "VOR", {
      layerId: "contour-vor",
      showFill: true,
      showLine: false,
      smooth: false,
    });
    const vorLevels = vorMap._sources.get("contour-vor-isoband-source").data.features.map((f) => f.properties.level);
    expect(vorLevels[0][0]).toBeLessThan(-20);
    expect(vorLevels[vorLevels.length - 1][1]).toBeGreaterThan(20);
  });

  it("4. Non-rain legends render alpha===0 stops as transparent rgba(...,0) while preserving proportional ticks", () => {
    const rhLegend = getPaletteBandsAndTicks(DEFAULT_COLORMAPS.RH, "RH", { unit: "%" });
    expect(rhLegend.ticks.map((t) => t.percent)).toEqual([0, 45, 60, 70, 80, 90, 100]);
    expect(rhLegend.bands[0].colorStr).toBe("rgba(245,245,245,0)");
    expect(rhLegend.bands[1].colorStr).toBe("rgba(220,240,255,0)");
    expect(rhLegend.bands[2].colorStr).toBe("rgb(160,215,255)");

    const radarLegend = getPaletteBandsAndTicks(DEFAULT_COLORMAPS.RADAR, "RADAR", { unit: "dBZ" });
    expect(radarLegend.bands[0].colorStr).toBe("rgba(240,240,240,0)");
  });

  it("5. Sounding and kinematic contours honor custom palettes instead of hardcoded cfg.colormap", () => {
    const customKey = "palette:custom-test-mono";
    setColormaps({
      ...COLORMAPS,
      [customKey]: [
        { val: -60, color: [11, 22, 33, 255] },
        { val: 40, color: [11, 22, 33, 255] },
      ],
    });

    // Sounding stations with smooth temperature gradient and cyclonic wind swirl
    const features = [];
    for (let lon = 108; lon <= 122; lon += 2) {
      for (let lat = 24; lat <= 38; lat += 2) {
        const dx = lon - 115;
        const dy = lat - 31;
        const speed = Math.min(40, Math.hypot(dx, dy) * 3 + 5);
        // Cyclonic tangents
        const u = -dy * 2;
        const v = dx * 2;
        const wd = (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
        features.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [lon, lat] },
          properties: {
            temperature: -25 + (lat - 24) * 1.5,
            height: 5500 + (lat - 24) * 20,
            wind_speed: speed,
            wind_dir: wd,
          },
        });
      }
    }
    const stns = { type: "FeatureCollection", features };

    const sndMap = makeMockMap();
    const sndRes = analyzeAndRenderSoundingElementContour(
      sndMap,
      stns,
      500,
      "TMP",
      { showFill: true, showLine: true, colormap: customKey },
      { id: "win-snd-custom", layers: [] }
    );
    expect(sndRes?.fills?.length).toBeGreaterThan(0);
    for (const f of sndRes.fills) {
      expect(f.properties.fillColor).toBe("rgb(11,22,33)");
    }

    const kinMap = makeMockMap();
    const kinRes = analyzeKinematicContours({
      map: kinMap,
      stationsGeoJSON: stns,
      rawElement: "VOR",
      level: 500,
      options: { showFill: true, showLine: true, colormap: customKey },
      win: { id: "win-kin-custom", layers: [] },
      isSounding: true,
    });
    expect(kinRes?.isobandFC?.features?.length).toBeGreaterThan(0);
    for (const f of kinRes.isobandFC.features) {
      expect(f.properties.fillColor).toBe("rgb(11,22,33)");
    }
  });
});
