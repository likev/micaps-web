import { describe, it, expect, afterEach } from "bun:test";
import { analyzeAndRenderSurfaceContours } from "../src/layers/surfaceAnalysis.js";
import { renderContourLayers } from "../src/layers/contourLayer.js";
import {
  DEFAULT_COLORMAPS,
  COLORMAPS,
  setColormaps,
  getHexColor,
  getElementLevels,
  getPaletteBandsAndTicks,
} from "../src/utils/colormaps.js";
import { loadXMLPalette } from "../src/utils/paletteLoader.js";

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

function makeRainStations({ peakLon = 115, peakLat = 30, peakVal = 35 } = {}) {
  const features = [];
  for (let lon = 105; lon <= 125; lon += 1.0) {
    for (let lat = 22; lat <= 38; lat += 1.0) {
      const d = Math.hypot(lon - peakLon, lat - peakLat);
      const rain = d < 4.5 ? Math.max(0, peakVal * Math.exp(-(d * d) / 6)) : 0;
      const props = { slp: 1012, temperature: 18 };
      if (rain >= 0.1) props.rain_6h = Math.round(rain * 10) / 10;
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: props,
      });
    }
  }
  return { type: "FeatureCollection", features };
}

describe("6h Precipitation (Surface Analysis) contour fill palette & position alignment", () => {
  const savedColormaps = { ...COLORMAPS };

  afterEach(() => {
    setColormaps(savedColormaps);
  });

  it("1. Rain colormap uses discrete bracket colors with zero midpoint RGB blending/superposition", () => {
    // Built-in RAIN6 stops: 0.1->(166,242,143), 1->(61,186,61), 10->(97,184,255), 25->(0,0,255), 50->(250,0,250)
    expect(getHexColor(0.05, "RAIN6")).toBe("rgba(0,0,0,0)");
    expect(getHexColor(0.55, "RAIN6")).toBe("rgb(166,242,143)");
    expect(getHexColor(5.5, "RAIN6")).toBe("rgb(61,186,61)");
    expect(getHexColor(17.5, "RAIN6")).toBe("rgb(97,184,255)");
    expect(getHexColor(37.5, "RAIN6")).toBe("rgb(0,0,255)");
    expect(getHexColor(75, "RAIN6")).toBe("rgb(250,0,250)");
    expect(getHexColor(175, "RAIN6")).toBe("rgb(128,0,64)");
    expect(getHexColor(300, "RAIN6")).toBe("rgb(80,0,0)");
  });

  it("2. Surface RAIN6 contour fills match built-in legend colors 1:1 and fill the peak core (no hollow center)", () => {
    const map = makeMockMap();
    const stations = makeRainStations({ peakLon: 115, peakLat: 30, peakVal: 35 });
    const res = analyzeAndRenderSurfaceContours(
      map,
      stations,
      "RAIN6",
      { showFill: true, showLine: false },
      { id: "win-rain6-builtin", layers: [] }
    );

    expect(res).not.toBeNull();
    const legend = getPaletteBandsAndTicks(DEFAULT_COLORMAPS.RAIN6, "RAIN6", { unit: "mm" });
    const fills = res.isobandFC.features;

    // Must include [0.1,1], [1,10], [10,25], and [25,50] (filling the 35mm core!)
    expect(fills.map((f) => f.properties.level)).toEqual([
      [0.1, 1],
      [1, 10],
      [10, 25],
      [25, 50],
    ]);

    for (let i = 0; i < fills.length; i++) {
      expect(fills[i].properties.fillColor).toBe(legend.bands[i].colorStr);
    }

    // Finer 0.25 deg grid preserves peak coordinates accurately
    expect(res.gridData.header.d_lon).toBe(0.25);
    expect(res.gridData.header.d_lat).toBe(0.25);
  });

  it("3. Surface RAIN6 respects custom XML palette (dark-6hRain.xml) and excludes transparent 0.00 entry from legend", async () => {
    const stops = await loadXMLPalette("/palettes/STAMPS/dark-6hRain.xml");
    expect(Array.isArray(stops)).toBe(true);
    const key = "palette:contour-surface-rain6";
    setColormaps({ ...COLORMAPS, [key]: stops });

    const legend = getPaletteBandsAndTicks(stops, "RAIN6", { unit: "mm", colormap: key });
    // Transparent 0.00 (rgba=255,255,255,0) must NOT appear as an opaque white band
    expect(legend.bands[0].startVal).toBeCloseTo(0.01, 4);
    expect(legend.bands[0].colorStr).toBe("rgb(203,244,202)");

    const levels = getElementLevels("RAIN6", 0, 150, key);
    expect(levels).toEqual([0.1, 1, 4, 13, 25, 60, 120]);

    const map = makeMockMap();
    const stations = makeRainStations({ peakLon: 115, peakLat: 30, peakVal: 140 });
    const res = analyzeAndRenderSurfaceContours(
      map,
      stations,
      "RAIN6",
      { showFill: true, showLine: false, colormap: key, palettePath: "/palettes/STAMPS/dark-6hRain.xml" },
      { id: "win-rain6-xml", layers: [] }
    );

    const fills = res.isobandFC.features;
    // Including extended top band [120, zMax] for 140mm core!
    expect(fills.length).toBe(7);
    expect(fills[6].properties.level[0]).toBe(120);
    expect(fills[6].properties.level[1]).toBeGreaterThan(120);

    for (let i = 0; i < fills.length; i++) {
      expect(fills[i].properties.fillColor).toBe(legend.bands[i].colorStr);
    }
  });

  it("4. renderContourLayers matches exact rain palette colors and extends above top stop", () => {
    const map = makeMockMap();
    const nLon = 10, nLat = 10;
    const values = new Float32Array(nLon * nLat);
    for (let r = 0; r < nLat; r++) {
      for (let c = 0; c < nLon; c++) {
        const d = Math.hypot(c - 5, r - 5);
        values[r * nLon + c] = d < 3 ? Math.max(0, 280 * Math.exp(-(d * d) / 2)) : 0;
      }
    }
    const gridData = {
      header: { start_lon: 110, end_lon: 119, start_lat: 25, end_lat: 34, n_lon: nLon, n_lat: nLat, d_lon: 1, d_lat: 1 },
      values,
      stats: { min: 0, max: 280 },
    };

    renderContourLayers(map, gridData, "RAIN6", {
      layerId: "contour-surface-rain6",
      showFill: true,
      showLine: false,
      smooth: false,
      colormap: "RAIN6",
    });

    const src = map._sources.get("contour-surface-rain6-isoband-source");
    expect(src?.data?.features?.length).toBe(7);
    const legend = getPaletteBandsAndTicks(DEFAULT_COLORMAPS.RAIN6, "RAIN6", { unit: "mm" });
    for (let i = 0; i < 7; i++) {
      expect(src.data.features[i].properties.fillColor).toBe(legend.bands[i].colorStr);
    }
  });
});
