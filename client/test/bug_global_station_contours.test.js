import { describe, it, expect } from "bun:test";
import { computeDomain } from "../src/layers/analysis/objectiveAnalysis.js";
import { generateStationWindGrid } from "../src/layers/analysis/stationWindGrid.js";
import { analyzeAndRenderSurfaceContours } from "../src/layers/surfaceAnalysis.js";
import { analyzeAndRenderSoundingElementContour } from "../src/layers/soundingAnalysis.js";
import { analyzeKinematicContours } from "../src/layers/analysis/kinematicContours.js";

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
    getBounds: () => ({ toArray: () => [[-180, -85], [180, 85]] }),
    _sources: sources,
  };
}

function makeGlobalStations() {
  const features = [];
  // Build dense clusters across 4 global regions: North America, Europe, East Asia, Australia
  const regions = [
    { lon0: -110, lon1: -80, lat0: 30, lat1: 50, peakLon: -95, peakLat: 40 },
    { lon0: -5, lon1: 25, lat0: 40, lat1: 58, peakLon: 10, peakLat: 49 },
    { lon0: 100, lon1: 125, lat0: 22, lat1: 42, peakLon: 115, peakLat: 32 },
    { lon0: 120, lon1: 150, lat0: -38, lat1: -18, peakLon: 135, peakLat: -28 },
  ];
  for (const reg of regions) {
    for (let lon = reg.lon0; lon <= reg.lon1; lon += 2) {
      for (let lat = reg.lat0; lat <= reg.lat1; lat += 2) {
        const d = Math.hypot(lon - reg.peakLon, lat - reg.peakLat);
        const rain = d < 6 ? Math.max(0, 28 * Math.exp(-(d * d) / 10)) : 0;
        const slp = 1015 - 12 * Math.exp(-(d * d) / 40);
        const hgt = 5600 + (Math.abs(lat) < 35 ? 240 : 0) - 180 * Math.exp(-(d * d) / 50);
        const temp = 25 - Math.abs(lat) * 0.6;
        const u = -(lat - reg.peakLat) * 1.5;
        const v = (lon - reg.peakLon) * 1.5;
        const props = {
          slp: Math.round(slp * 10) / 10,
          height: Math.round(hgt),
          temperature: Math.round(temp * 10) / 10,
          u,
          v,
          wind_speed: Math.hypot(u, v),
        };
        if (rain >= 0.1) props.rain_6h = Math.round(rain * 10) / 10;
        features.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [lon, lat] },
          properties: props,
        });
      }
    }
  }
  return { type: "FeatureCollection", features };
}

function collectFeatureLonLatBounds(fc) {
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  const visit = (coords) => {
    if (!Array.isArray(coords) || coords.length === 0) return;
    if (typeof coords[0] === "number") {
      if (coords[0] < minLon) minLon = coords[0];
      if (coords[0] > maxLon) maxLon = coords[0];
      if (coords[1] < minLat) minLat = coords[1];
      if (coords[1] > maxLat) maxLat = coords[1];
    } else {
      for (const c of coords) visit(c);
    }
  };
  for (const f of fc?.features || []) {
    visit(f?.geometry?.coordinates);
  }
  return { minLon, maxLon, minLat, maxLat };
}

describe("Global Surface & Upper-Air contour/fill & wind-grid support", () => {
  it("1. computeDomain covers global bounds without China clamping and preserves fine spacing regionally", () => {
    // Global points spanning Western/Eastern and Northern/Southern hemispheres
    const globalPts = [[-165, -55], [-90, 40], [10, 50], [116, 39], [160, -35]];
    const domGlobal = computeDomain(globalPts, 2.0, 0.25);
    expect(domGlobal.minLon).toBeLessThan(-160);
    expect(domGlobal.maxLon).toBeGreaterThan(155);
    expect(domGlobal.minLat).toBeLessThan(-50);
    expect(domGlobal.maxLat).toBeGreaterThan(48);
    // Adaptive spacing keeps cell count reasonable
    expect(domGlobal.x.length * domGlobal.y.length).toBeLessThanOrEqual(80000);
    expect(domGlobal.dDeg).toBeGreaterThanOrEqual(0.5);

    // Regional China points keep exact 0.25 deg and 0.5 deg spacing
    const chinaPts = [[75, 18], [135, 53]];
    const domChinaRain = computeDomain(chinaPts, 1.0, 0.25);
    expect(domChinaRain.dDeg).toBe(0.25);
    const domChinaSlp = computeDomain(chinaPts, 1.0, 0.5);
    expect(domChinaSlp.dDeg).toBe(0.5);
  });

  it("2. Surface SLP and RAIN6 contours/fills render globally across Americas, Europe, Asia, and Australia", () => {
    const stations = makeGlobalStations();
    const map = makeMockMap();

    const slpRes = analyzeAndRenderSurfaceContours(
      map,
      stations,
      "SLP",
      { showFill: true, showLine: true },
      { id: "win-global-slp", layers: [] }
    );
    expect(slpRes).not.toBeNull();
    const slpBounds = collectFeatureLonLatBounds(slpRes.isolineFC);
    expect(slpBounds.minLon).toBeLessThan(-85); // North America included
    expect(slpBounds.maxLon).toBeGreaterThan(140); // Australia/East Asia included
    expect(slpBounds.minLat).toBeLessThan(-20); // Southern Hemisphere included

    const rainRes = analyzeAndRenderSurfaceContours(
      map,
      stations,
      "RAIN6",
      { showFill: true, showLine: false },
      { id: "win-global-rain", layers: [] }
    );
    expect(rainRes).not.toBeNull();
    const rainBounds = collectFeatureLonLatBounds(rainRes.isobandFC);
    expect(rainBounds.minLon).toBeLessThan(-85);
    expect(rainBounds.maxLon).toBeGreaterThan(130);
    expect(rainBounds.minLat).toBeLessThan(-22);
  });

  it("3. Upper-air HGT sounding contours render globally (not clamped to China)", () => {
    const stations = makeGlobalStations();
    const map = makeMockMap();

    const hgtRes = analyzeAndRenderSoundingElementContour(
      map,
      stations,
      500,
      "HGT",
      { showFill: true, showLine: true },
      { id: "win-global-hgt", layers: [] }
    );
    expect(hgtRes).not.toBeNull();
    const hgtBounds = collectFeatureLonLatBounds({ features: hgtRes.lines });
    expect(hgtBounds.minLon).toBeLessThan(-85);
    expect(hgtBounds.maxLon).toBeGreaterThan(140);
    expect(hgtBounds.minLat).toBeLessThan(-20);
  });

  it("4. generateStationWindGrid and global VOR kinematics cover full global bounds with fast spatial bucketing", () => {
    const stations = makeGlobalStations();
    const grid = generateStationWindGrid(stations, 500);
    expect(grid).not.toBeNull();
    expect(grid.header.start_lon).toBeLessThan(-105);
    expect(grid.header.end_lon).toBeGreaterThan(145);
    expect(grid.header.start_lat).toBeLessThan(-35);
    expect(grid.header.end_lat).toBeGreaterThan(55);

    const map = makeMockMap();
    const vorRes = analyzeKinematicContours({
      map,
      stationsGeoJSON: stations,
      rawElement: "VOR",
      level: 500,
      options: { showFill: true, showLine: true },
      win: { id: "win-global-vor", layers: [] },
      isSounding: true,
    });
    expect(vorRes).not.toBeNull();
    const vorBounds = collectFeatureLonLatBounds(vorRes.isobandFC);
    expect(vorBounds.minLon).toBeLessThan(-85);
    expect(vorBounds.maxLon).toBeGreaterThan(130);
    expect(vorBounds.minLat).toBeLessThan(-20);
  });
});
