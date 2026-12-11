// pluginLayerAdapter.js - Bridges plugin data (GeoJSON, lon/lat/val points, 2D grids,
// images, raster tiles) into MapLibre GL + MICAPS-Web LayersPanel & Legend.

import { addOrUpdateLayer, removeLayer, syncLayerControlForWindow } from "../ui/layerControl.js";
import { getActiveWindow } from "../ui/tabWindowManager.js";
import { renderContourLayers, removeContourLayer } from "../layers/contourLayer.js";
import { renderGridRaster, removeRasterLayer } from "../layers/rasterLayer.js";
import { renderWindStreamlines, renderGridWindBarbs, stopWindAnimation, removeGridWindBarbs } from "../layers/windLayer.js";
import { renderStationWeatherPlots, removeStationLayer } from "../layers/stationLayer.js";
import { updateLegend, removeLegend } from "../ui/legend.js";
import { getHexColor, COLORMAPS, setColormaps } from "../utils/colormaps.js";
import { loadXMLPalette } from "../utils/paletteLoader.js";
import {
  renderPluginWindBarbsOverlay,
  getPluginWindBarbsController,
  removePluginWindBarbsOverlay,
} from "./pluginWindBarbs.js";

export function makePluginLayerId(pluginId, localId) {
  const safePlugin = String(pluginId || "plugin").replace(/[^a-z0-9_-]/gi, "-");
  const safeLocal = String(localId || "layer").replace(/[^a-z0-9_-]/gi, "-");
  return `plugin-${safePlugin}-${safeLocal}`;
}

/**
 * Normalize either standard MICAPS gridData ({ header, values, u, v, stats }) or a
 * simplified user grid ({ lons, lats, values }) into a valid MICAPS gridData object.
 */
export function normalizePluginGridData(input) {
  if (!input || typeof input !== "object") {
    throw new Error("addGrid requires a gridData object");
  }
  if (input.header && (Array.isArray(input.values) || (Array.isArray(input.u) && Array.isArray(input.v)))) {
    const out = { ...input };
    if (!out.stats && Array.isArray(out.values)) {
      out.stats = computeMinMax2D(out.values);
    }
    return out;
  }

  const { lons, lats, values, u, v } = input;
  if (!Array.isArray(lons) || !Array.isArray(lats) || lons.length < 2 || lats.length < 2) {
    throw new Error("Simplified gridData requires lons[], lats[] (length >= 2) and values[][] (or u/v)");
  }
  const nLon = lons.length;
  const nLat = lats.length;
  const startLon = Number(lons[0]);
  const endLon = Number(lons[nLon - 1]);
  const startLat = Number(lats[0]);
  const endLat = Number(lats[nLat - 1]);
  const dx = (endLon - startLon) / (nLon - 1);
  const dy = (endLat - startLat) / (nLat - 1);

  const normalized = {
    type: u && v ? "grid_uv" : "grid",
    header: {
      start_lon: startLon,
      end_lon: endLon,
      start_lat: startLat,
      end_lat: endLat,
      dx,
      dy,
      d_lon: Math.abs(dx),
      d_lat: Math.abs(dy),
      n_lon: nLon,
      n_lat: nLat,
    },
  };
  if (Array.isArray(values)) {
    normalized.values = values;
    normalized.stats = input.stats || computeMinMax2D(values);
  }
  if (Array.isArray(u) && Array.isArray(v)) {
    normalized.u = u;
    normalized.v = v;
    if (!normalized.stats) {
      let maxSpd = 0;
      for (let j = 0; j < u.length; j++) {
        for (let i = 0; i < (u[j]?.length || 0); i++) {
          const s = Math.hypot(Number(u[j][i]) || 0, Number(v[j]?.[i]) || 0);
          if (s > maxSpd) maxSpd = s;
        }
      }
      normalized.stats = { min: 0, max: maxSpd || 20 };
    }
  }
  return normalized;
}

function computeMinMax2D(values) {
  let min = Infinity;
  let max = -Infinity;
  for (let j = 0; j < values.length; j++) {
    const row = values[j];
    if (!row) continue;
    for (let i = 0; i < row.length; i++) {
      const v = Number(row[i]);
      if (Number.isFinite(v) && v < 9999 && v > -9999) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1 };
  }
  return { min, max };
}

/**
 * Simple IDW (Inverse Distance Weighting) gridder for lon/lat/val point lists when
 * a plugin wants quick contours/shading directly from scattered points.
 */
export function interpolatePointsToGrid(points, opts = {}) {
  const valid = (Array.isArray(points) ? points : [])
    .map((p) => ({
      lon: Number(p?.lon ?? p?.lng ?? p?.longitude),
      lat: Number(p?.lat ?? p?.latitude),
      val: Number(p?.val ?? p?.value),
    }))
    .filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat) && Number.isFinite(p.val));

  if (valid.length < 3) {
    throw new Error("interpolatePointsToGrid requires at least 3 valid { lon, lat, val } points");
  }

  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const p of valid) {
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
  }

  const pad = Number(opts.padding ?? 1.0);
  const startLon = opts.startLon ?? (minLon - pad);
  const endLon = opts.endLon ?? (maxLon + pad);
  const startLat = opts.startLat ?? (minLat - pad);
  const endLat = opts.endLat ?? (maxLat + pad);
  const nLon = Math.max(6, Math.min(120, Math.round(Number(opts.nLon ?? 32))));
  const nLat = Math.max(6, Math.min(120, Math.round(Number(opts.nLat ?? 28))));
  const power = Number(opts.power ?? 2);
  const dx = (endLon - startLon) / (nLon - 1);
  const dy = (endLat - startLat) / (nLat - 1);

  const values = [];
  for (let j = 0; j < nLat; j++) {
    const lat = startLat + j * dy;
    const row = new Array(nLon);
    for (let i = 0; i < nLon; i++) {
      const lon = startLon + i * dx;
      let num = 0;
      let den = 0;
      let exact = null;
      for (const p of valid) {
        const d2 = (lon - p.lon) * (lon - p.lon) + (lat - p.lat) * (lat - p.lat);
        if (d2 < 1e-8) {
          exact = p.val;
          break;
        }
        const w = 1 / Math.pow(d2, power / 2);
        num += w * p.val;
        den += w;
      }
      row[i] = exact !== null ? exact : (den > 0 ? num / den : 0);
    }
    values.push(row);
  }

  return {
    type: "grid",
    header: {
      start_lon: startLon,
      end_lon: endLon,
      start_lat: startLat,
      end_lat: endLat,
      dx,
      dy,
      d_lon: Math.abs(dx),
      d_lat: Math.abs(dy),
      n_lon: nLon,
      n_lat: nLat,
    },
    values,
    stats: computeMinMax2D(values),
  };
}

function safeRemoveMapLayer(map, id) {
  try {
    if (map && typeof map.getLayer === "function" && map.getLayer(id)) {
      map.removeLayer(id);
    }
  } catch {}
}

function safeRemoveMapSource(map, id) {
  try {
    if (map && typeof map.getSource === "function" && map.getSource(id)) {
      map.removeSource(id);
    }
  } catch {}
}

export function addPluginGeoJSONLayer(map, win, pluginId, opts = {}) {
  if (!map) throw new Error("No active map available for addGeoJSON");
  const fullId = makePluginLayerId(pluginId, opts.id || `geojson-${Date.now()}`);
  const snap = win?.layerSnapshots?.find((s) => s.id === fullId);
  const srcId = `${fullId}-src`;
  const mainLayerId = `${fullId}-lyr`;
  const labelLayerId = `${fullId}-lbl`;
  const visible = snap ? snap.visible !== false : (opts.visible !== false);
  const layerType = opts.type || "circle";
  const data = opts.data || { type: "FeatureCollection", features: [] };

  const defaultPaint =
    layerType === "line"
      ? { "line-color": "#58a6ff", "line-width": 2.5, "line-opacity": 0.9 }
      : layerType === "fill"
        ? { "fill-color": "#58a6ff", "fill-opacity": 0.45, "fill-outline-color": "#ffffff" }
        : layerType === "symbol"
          ? { "text-color": "#ffffff", "text-halo-color": "#0d1117", "text-halo-width": 1.5 }
          : {
              "circle-radius": 6,
              "circle-color": ["coalesce", ["get", "_color"], "#58a6ff"],
              "circle-stroke-width": 1.5,
              "circle-stroke-color": "#ffffff",
              "circle-opacity": 0.92,
            };

  const paint = { ...defaultPaint, ...(opts.paint || {}) };
  const layout = { visibility: visible ? "visible" : "none", ...(opts.layout || {}) };

  const existingSrc = map.getSource?.(srcId);
  if (existingSrc && typeof existingSrc.setData === "function") {
    existingSrc.setData(data);
    if (map.getLayer?.(mainLayerId)) {
      map.setLayoutProperty?.(mainLayerId, "visibility", visible ? "visible" : "none");
    }
  } else {
    safeRemoveMapLayer(map, labelLayerId);
    safeRemoveMapLayer(map, mainLayerId);
    safeRemoveMapSource(map, srcId);
    map.addSource?.(srcId, { type: "geojson", data });
    map.addLayer?.({
      id: mainLayerId,
      type: layerType,
      source: srcId,
      layout,
      paint,
    });
  }

  const mapLayerIds = [mainLayerId];
  if (opts.showLabels && opts.labelField) {
    if (!map.getLayer?.(labelLayerId)) {
      map.addLayer?.({
        id: labelLayerId,
        type: "symbol",
        source: srcId,
        layout: {
          visibility: visible ? "visible" : "none",
          "text-field": ["to-string", ["get", opts.labelField]],
          "text-size": opts.labelSize || 11,
          "text-offset": [0, -1.25],
          "text-anchor": "bottom",
          "text-allow-overlap": Boolean(opts.allowLabelOverlap),
        },
        paint: {
          "text-color": opts.labelColor || "#f0f6fc",
          "text-halo-color": "rgba(13, 17, 23, 0.9)",
          "text-halo-width": 1.4,
        },
      });
    } else {
      map.setLayoutProperty?.(labelLayerId, "visibility", visible ? "visible" : "none");
    }
    mapLayerIds.push(labelLayerId);
  }

  let clickCleanup = null;
  if (typeof opts.onFeatureClick === "function" && typeof map.on === "function") {
    const onClick = (e) => {
      const feat = e?.features?.[0];
      if (!feat) return;
      const lngLat = e.lngLat ? [e.lngLat.lng, e.lngLat.lat] : null;
      try {
        opts.onFeatureClick(feat, lngLat);
      } catch (err) {
        console.warn(`[Plugin:${pluginId}] onFeatureClick error:`, err);
      }
    };
    map.on("click", mainLayerId, onClick);
    clickCleanup = () => {
      try {
        map.off?.("click", mainLayerId, onClick);
      } catch {}
    };
  }

  addOrUpdateLayer({
    id: fullId,
    name: opts.name || opts.id || "Plugin GeoJSON",
    type: "plugin-geojson",
    pluginId,
    element: opts.element || "PLUGIN",
    colormap: opts.colormap || null,
    groupId: opts.groupId || `plugin-${pluginId}`,
    visible,
    removable: true,
    color: opts.color || "#58a6ff",
    stats: opts.stats || null,
    config: {
      opacity: snap?.config?.opacity ?? opts.opacity ?? 0.9,
      ...(opts.config || {}),
    },
    _pluginMapLayers: mapLayerIds,
    _pluginMapSources: [srcId],
    _pluginLayerType: layerType,
    _pluginCleanup: clickCleanup,
    _pluginPointsData: opts._pluginPointsData || null,
    _pluginPointsMeta: opts._pluginPointsMeta || null,
  }, win);

  if (opts.colormap && opts.stats && visible) {
    updateLegend(opts.element || opts.colormap, opts.colormap, opts.stats.min, opts.stats.max, win, {
      layerId: fullId,
      id: fullId,
      name: opts.name || fullId,
    });
  }

  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
  return fullId;
}

/**
 * Convenience helper for rendering a local or remote lon/lat/val point list.
 */
export function addPluginPointsLayer(map, win, pluginId, opts = {}) {
  const fullId = makePluginLayerId(pluginId, opts.id || `points-${Date.now()}`);
  const snap = win?.layerSnapshots?.find((s) => s.id === fullId);
  const points = Array.isArray(opts.points) ? opts.points : [];
  const elementName = opts.element || opts.colormap || "TMP";
  const colormapName = snap?.colormap || snap?.config?.colormap || opts.colormap || elementName;
  const radius = Number(snap?.config?.radius ?? opts.radius ?? 7) || 7;
  const plotScale = Number(snap?.config?.plotScale ?? opts.plotScale ?? 1.0) || 1.0;
  const showLabels = snap?.config?.showLabels !== undefined ? Boolean(snap.config.showLabels) : (opts.showLabels !== false);
  const opacity = snap?.config?.opacity ?? opts.opacity ?? 0.95;

  const { features, min, max, parsed } = buildPluginPointsGeoJSON(points, elementName, colormapName, opts.unit || "");

  return addPluginGeoJSONLayer(map, win, pluginId, {
    ...opts,
    type: "circle",
    data: { type: "FeatureCollection", features },
    showLabels,
    labelField: "_label",
    labelSize: Math.round((opts.labelSize || 11) * plotScale),
    colormap: opts.showLegend !== false ? colormapName : null,
    stats: { min, max },
    opacity,
    config: {
      opacity,
      colormap: colormapName,
      palettePath: snap?.config?.palettePath || opts.palettePath || "",
      radius,
      plotScale,
      showLabels,
      showLegend: opts.showLegend !== false,
    },
    _pluginPointsData: parsed,
    _pluginPointsMeta: {
      element: elementName,
      unit: opts.unit || "",
      showLegend: opts.showLegend !== false,
      labelSize: opts.labelSize || 11,
    },
    paint: {
      "circle-radius": radius * plotScale,
      "circle-color": ["get", "_color"],
      "circle-stroke-width": 1.5,
      "circle-stroke-color": "#ffffff",
      "circle-opacity": opacity,
      ...(opts.paint || {}),
    },
  });
}

function buildPluginPointsGeoJSON(points, elementName, colormapName, unit = "") {
  let min = Infinity;
  let max = -Infinity;
  const parsed = [];

  for (const p of points) {
    const lon = Number(p?.lon ?? p?.lng ?? p?.longitude);
    const lat = Number(p?.lat ?? p?.latitude);
    const val = Number(p?.val ?? p?.value);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (Number.isFinite(val)) {
      if (val < min) min = val;
      if (val > max) max = val;
    }
    parsed.push({ ...p, lon, lat, val });
  }
  if (!Number.isFinite(min)) {
    min = 0;
    max = 1;
  }

  const features = parsed.map((p, idx) => {
    let hex = p.color || "#58a6ff";
    if (!p.color && Number.isFinite(p.val)) {
      const resolvedHex = getHexColor(p.val, elementName, colormapName, min, max);
      if (resolvedHex && resolvedHex !== "rgba(0,0,0,0)") {
        hex = resolvedHex;
      }
    }
    const labelText = p.label !== undefined
      ? String(p.label)
      : (Number.isFinite(p.val) ? `${p.val}${unit}` : "");
    return {
      type: "Feature",
      id: idx,
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      properties: {
        ...p,
        _color: hex,
        _label: labelText,
      },
    };
  });

  return { features, min, max, parsed };
}

/**
 * Renders discrete station/point wind records as CMA/MICAPS metric wind barbs
 * using MICAPS-Web's native drawWindBarbCanvas symbology on a Canvas 2D overlay.
 */
export function addPluginWindBarbsLayer(map, win, pluginId, opts = {}) {
  if (!map) throw new Error("No active map available for addWindBarbs");
  const fullId = makePluginLayerId(pluginId, opts.id || `windbarbs-${Date.now()}`);
  const snap = win?.layerSnapshots?.find((s) => s.id === fullId);
  const visible = snap ? snap.visible !== false : (opts.visible !== false);
  const opacity = snap?.config?.opacity ?? opts.opacity ?? 0.95;
  const plotScale = Number(snap?.config?.plotScale ?? opts.plotScale ?? 1.0) || 1.0;
  const showLabels = snap?.config?.showLabels !== undefined ? Boolean(snap.config.showLabels) : (opts.showLabels !== false);
  const colorBySpeed = snap?.config?.colorBySpeed !== undefined ? Boolean(snap.config.colorBySpeed) : (opts.colorBySpeed !== false);
  const colormap = snap?.colormap || snap?.config?.colormap || opts.colormap || "WIND";
  const element = opts.element || "WIND";

  const { stats } = renderPluginWindBarbsOverlay(map, fullId, {
    ...opts,
    visible,
    opacity,
    plotScale,
    showLabels,
    colorBySpeed,
    colormap,
    element,
  });

  addOrUpdateLayer({
    id: fullId,
    name: opts.name || opts.id || "Wind Barbs (Plugin)",
    type: "plugin-wind-barbs",
    pluginId,
    element,
    model: opts.model || `PLUGIN:${pluginId}`,
    colormap,
    groupId: opts.groupId || `plugin-${pluginId}`,
    visible,
    removable: true,
    color: opts.color || "#38bdf8",
    stats,
    config: {
      opacity,
      plotScale,
      showLabels,
      colorBySpeed,
      colormap,
      palettePath: snap?.config?.palettePath || opts.palettePath || "",
      showLegend: opts.showLegend !== false,
    },
  }, win);

  if (visible && opts.showLegend !== false && colorBySpeed) {
    updateLegend(element, colormap, stats.min, stats.max, win, {
      layerId: fullId,
      id: fullId,
      name: opts.name || "Wind Speed",
    });
  }

  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
  return fullId;
}

/**
 * Renders a plugin station collection using MICAPS-Web's native 9-position WMO/CMA
 * station weather plot renderer (wind barbs, temp, rain, pressure, StationFilter, Plot Scale).
 */
export function addPluginStationsLayer(map, win, pluginId, opts = {}) {
  if (!map) throw new Error("No active map available for addStations");
  const fullId = makePluginLayerId(pluginId, opts.id || `stations-${Date.now()}`);
  const snap = win?.layerSnapshots?.find((s) => s.id === fullId);
  const visible = snap ? snap.visible !== false : (opts.visible !== false);

  let geojson;
  if (opts.data?.type === "FeatureCollection" && Array.isArray(opts.data.features)) {
    geojson = opts.data;
  } else {
    const list = Array.isArray(opts.stations) ? opts.stations : (Array.isArray(opts.points) ? opts.points : []);
    const features = list
      .map((s) => {
        const lon = Number(s?.lon ?? s?.lng ?? s?.longitude);
        const lat = Number(s?.lat ?? s?.latitude);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [lon, lat] },
          properties: { ...s },
        };
      })
      .filter(Boolean);
    geojson = { type: "FeatureCollection", features };
  }

  const stnConfig = {
    showTemp: opts.showTemp ?? true,
    showDewpoint: opts.showDewpoint ?? false,
    showWind: opts.showWind ?? true,
    showPressure: opts.showPressure ?? false,
    showCloud: opts.showCloud ?? false,
    showWeather: opts.showWeather ?? false,
    showRain6: opts.showRain6 ?? false,
    showVisibility: opts.showVisibility ?? false,
    showStationId: opts.showStationId ?? false,
    plotScale: Number(opts.plotScale ?? 1.0) || 1.0,
    ...(opts.config || {}),
    ...(snap?.config || {}),
  };

  renderStationWeatherPlots(map, geojson, visible, stnConfig, fullId);

  addOrUpdateLayer({
    id: fullId,
    name: opts.name || opts.id || "Plugin Stations",
    type: "station",
    pluginId,
    element: opts.element || "PLOT",
    model: opts.model || `PLUGIN:${pluginId}`,
    groupId: opts.groupId || `plugin-${pluginId}`,
    visible,
    removable: true,
    color: opts.color || "#38bdf8",
    stationsGeoJSON: geojson,
    config: stnConfig,
  }, win);

  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
  return fullId;
}

/**
 * Renders a 2D meteorological grid using MICAPS-Web's native contour, raster, wind & legend pipeline.
 */
export function addPluginGridLayer(map, win, pluginId, opts = {}) {
  if (!map) throw new Error("No active map available for addGrid");
  const fullId = makePluginLayerId(pluginId, opts.id || `grid-${Date.now()}`);
  const snap = win?.layerSnapshots?.find((s) => s.id === fullId);
  const gridData = normalizePluginGridData(opts.gridData);
  const element = opts.element || "TMP";
  const colormap = snap?.colormap || snap?.config?.colormap || opts.colormap || element;
  const render = { ...(opts.render || {}), ...(snap?.config || {}) };
  const visible = snap ? snap.visible !== false : (opts.visible !== false);
  const isWind = Boolean(opts.isWind || (gridData.u && gridData.v && !gridData.values));
  const showFill = render.showFill !== undefined ? Boolean(render.showFill) : (!isWind && !render.showRaster);
  const showRaster = Boolean(render.showRaster);
  const showLine = render.showLine !== undefined ? Boolean(render.showLine) : !isWind;
  const showLabels = render.showLabels !== undefined ? Boolean(render.showLabels) : showLine;
  const opacity = render.opacity ?? 0.75;
  const lineColor = snap?.color || render.lineColor || "#ffffff";
  const lineWidth = render.lineWidth ?? 1.8;

  if (isWind && win) {
    win.windGridData = gridData;
  }

  if (!isWind && (showFill || showLine)) {
    renderContourLayers(map, gridData, element, {
      layerId: fullId,
      levels: render.levels,
      interval: render.interval,
      showFill: visible && showFill,
      showRaster: false,
      showLine: visible && showLine,
      showLabels: visible && showLabels,
      lineColor,
      lineWidth,
      opacity,
      colormap,
      smooth: render.smooth !== false,
      smoothIterations: render.smoothIterations ?? 2,
      viewportBounds: typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
    });
  }

  if (showRaster && visible) {
    renderGridRaster(map, gridData, element, colormap, {
      layerId: fullId,
      opacity,
    });
  }

  if (isWind && gridData.u && gridData.v) {
    if (visible && render.showWind !== false) {
      renderWindStreamlines(map, gridData);
    }
    if (visible && render.showBarbs) {
      renderGridWindBarbs(map, gridData);
    }
  }

  addOrUpdateLayer({
    id: fullId,
    name: opts.name || opts.id || `${element} (Plugin)`,
    type: isWind ? "wind" : "contour",
    pluginId,
    element,
    model: opts.model || `PLUGIN:${pluginId}`,
    level: opts.level ?? null,
    groupId: opts.groupId || `plugin-${pluginId}`,
    gridData,
    colormap,
    color: lineColor,
    visible,
    removable: true,
    config: isWind
      ? { showWind: render.showWind !== false, showBarbs: Boolean(render.showBarbs), showRaster }
      : { showFill, showLine, showLabels, showRaster, opacity, lineColor, lineWidth, smooth: render.smooth !== false, smoothIterations: render.smoothIterations ?? 2 },
  }, win);

  if (visible && (showFill || showRaster)) {
    updateLegend(element, colormap, gridData.stats?.min, gridData.stats?.max, win, {
      layerId: fullId,
      id: fullId,
      name: opts.name || element,
    });
  }

  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
  return fullId;
}

export function addPluginImageOverlay(map, win, pluginId, opts = {}) {
  if (!map) throw new Error("No active map available for addImageOverlay");
  if (!opts.url || !Array.isArray(opts.bounds) || opts.bounds.length !== 4) {
    throw new Error("addImageOverlay requires url and 4 corner coordinates bounds [[w,n],[e,n],[e,s],[w,s]]");
  }
  const fullId = makePluginLayerId(pluginId, opts.id || `image-${Date.now()}`);
  const srcId = `${fullId}-src`;
  const lyrId = `${fullId}-lyr`;
  const visible = opts.visible !== false;
  const opacity = opts.opacity ?? 0.85;

  safeRemoveMapLayer(map, lyrId);
  safeRemoveMapSource(map, srcId);
  map.addSource?.(srcId, {
    type: "image",
    url: opts.url,
    coordinates: opts.bounds,
  });
  map.addLayer?.({
    id: lyrId,
    type: "raster",
    source: srcId,
    layout: { visibility: visible ? "visible" : "none" },
    paint: { "raster-opacity": opacity },
  });

  addOrUpdateLayer({
    id: fullId,
    name: opts.name || opts.id || "Plugin Image",
    type: "plugin-image",
    pluginId,
    element: opts.element || "IMAGE",
    groupId: opts.groupId || `plugin-${pluginId}`,
    visible,
    removable: true,
    config: { opacity },
    _pluginMapLayers: [lyrId],
    _pluginMapSources: [srcId],
    _pluginLayerType: "raster",
  }, win);

  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
  return fullId;
}

export function addPluginTileLayer(map, win, pluginId, opts = {}) {
  if (!map) throw new Error("No active map available for addTileLayer");
  if (!Array.isArray(opts.tiles) || opts.tiles.length === 0) {
    throw new Error("addTileLayer requires tiles[] URL template array");
  }
  const fullId = makePluginLayerId(pluginId, opts.id || `tiles-${Date.now()}`);
  const srcId = `${fullId}-src`;
  const lyrId = `${fullId}-lyr`;
  const visible = opts.visible !== false;
  const opacity = opts.opacity ?? 0.8;

  safeRemoveMapLayer(map, lyrId);
  safeRemoveMapSource(map, srcId);
  map.addSource?.(srcId, {
    type: "raster",
    tiles: opts.tiles,
    tileSize: opts.tileSize || 256,
    attribution: opts.attribution || "",
  });
  map.addLayer?.({
    id: lyrId,
    type: "raster",
    source: srcId,
    layout: { visibility: visible ? "visible" : "none" },
    paint: { "raster-opacity": opacity },
  });

  addOrUpdateLayer({
    id: fullId,
    name: opts.name || opts.id || "Plugin Tiles",
    type: "plugin-tile",
    pluginId,
    element: opts.element || "TILES",
    groupId: opts.groupId || `plugin-${pluginId}`,
    visible,
    removable: true,
    config: { opacity },
    _pluginMapLayers: [lyrId],
    _pluginMapSources: [srcId],
    _pluginLayerType: "raster",
  }, win);

  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
  return fullId;
}

export function isCustomPluginLayerType(type) {
  return (
    type === "plugin-geojson" ||
    type === "plugin-wind-barbs" ||
    type === "plugin-image" ||
    type === "plugin-tile"
  );
}

export function setPluginLayerVisibility(map, layer, visible) {
  if (!map || !layer) return;
  if (layer.type === "plugin-wind-barbs") {
    getPluginWindBarbsController(layer.id)?.setVisible(visible);
    return;
  }
  const vis = visible ? "visible" : "none";
  const ids = Array.isArray(layer._pluginMapLayers) ? layer._pluginMapLayers : [];
  for (const id of ids) {
    try {
      if (map.getLayer?.(id)) {
        map.setLayoutProperty?.(id, "visibility", vis);
      }
    } catch {}
  }
}

export function setPluginLayerOpacity(map, layer, opacity) {
  if (!map || !layer) return;
  if (layer.type === "plugin-wind-barbs") {
    getPluginWindBarbsController(layer.id)?.setOpacity(opacity);
    return;
  }
  const val = Math.max(0, Math.min(1, Number(opacity)));
  const ids = Array.isArray(layer._pluginMapLayers) ? layer._pluginMapLayers : [];
  const t = layer._pluginLayerType || "raster";
  const prop =
    t === "fill" ? "fill-opacity"
      : t === "line" ? "line-opacity"
        : t === "circle" ? "circle-opacity"
          : t === "symbol" ? "text-opacity"
            : "raster-opacity";
  for (const id of ids) {
    try {
      if (map.getLayer?.(id)) {
        map.setPaintProperty?.(id, prop, val);
      }
    } catch {}
  }
}

/**
 * Applies live palette, plotScale/radius, showLabels, colorBySpeed, and opacity
 * updates from LayersPanel (LayerRow -> configActions) to plugin point & wind-barb layers.
 */
export async function applyPluginLayerConfig(map, layer, win, patch = {}) {
  if (!map || !layer || !patch || typeof patch !== "object") return;
  layer.config = { ...(layer.config || {}), ...patch };

  let nextColormap = patch.colormap !== undefined ? patch.colormap : (layer.colormap || layer.config?.colormap);
  if (patch.palettePath !== undefined) {
    if (patch.palettePath) {
      const paletteKey = `palette:${layer.id}`;
      try {
        const stops = await loadXMLPalette(patch.palettePath);
        if (stops && stops.length >= 2) {
          setColormaps({ ...COLORMAPS, [paletteKey]: stops });
          nextColormap = paletteKey;
        }
      } catch (err) {
        console.warn(`[PluginLayer] Failed to load XML palette ${patch.palettePath}:`, err);
      }
    } else {
      nextColormap = layer.element || "TMP";
    }
  }
  if (nextColormap) {
    layer.colormap = nextColormap;
    layer.config.colormap = nextColormap;
  }

  if (layer.type === "plugin-wind-barbs") {
    const ctrl = getPluginWindBarbsController(layer.id);
    if (ctrl) {
      ctrl.updateConfig({
        ...patch,
        colormap: nextColormap || ctrl.state.colormap,
      });
      if (layer.visible !== false && layer.config?.showLegend !== false && ctrl.state.colorBySpeed) {
        updateLegend(layer.element || "WIND", ctrl.state.colormap, ctrl.state.stats.min, ctrl.state.stats.max, win, {
          layerId: layer.id,
          id: layer.id,
          name: layer.name || "Wind Speed",
        });
      }
    }
    return;
  }

  if (layer.type === "plugin-geojson") {
    const mainLayerId = `${layer.id}-lyr`;
    const labelLayerId = `${layer.id}-lbl`;
    const srcId = `${layer.id}-src`;

    if (patch.opacity !== undefined) {
      setPluginLayerOpacity(map, layer, patch.opacity);
    }

    if ((patch.radius !== undefined || patch.plotScale !== undefined) && map.getLayer?.(mainLayerId)) {
      const r = Number(layer.config?.radius ?? 7) || 7;
      const sc = Number(layer.config?.plotScale ?? 1.0) || 1.0;
      try {
        map.setPaintProperty?.(mainLayerId, "circle-radius", r * sc);
      } catch {}
      if (map.getLayer?.(labelLayerId)) {
        const baseSz = Number(layer._pluginPointsMeta?.labelSize ?? 11) || 11;
        try {
          map.setLayoutProperty?.(labelLayerId, "text-size", Math.round(baseSz * sc));
        } catch {}
      }
    }

    if (patch.showLabels !== undefined && map.getLayer?.(labelLayerId)) {
      try {
        map.setLayoutProperty?.(labelLayerId, "visibility", (layer.visible !== false && patch.showLabels) ? "visible" : "none");
      } catch {}
    }

    if ((patch.colormap !== undefined || patch.palettePath !== undefined) && Array.isArray(layer._pluginPointsData)) {
      const elem = layer._pluginPointsMeta?.element || layer.element || "TMP";
      const unit = layer._pluginPointsMeta?.unit || "";
      const { features, min, max } = buildPluginPointsGeoJSON(layer._pluginPointsData, elem, nextColormap || elem, unit);
      layer.stats = { min, max };
      const src = map.getSource?.(srcId);
      if (src && typeof src.setData === "function") {
        src.setData({ type: "FeatureCollection", features });
      }
      if (layer.visible !== false && layer.config?.showLegend !== false && nextColormap) {
        updateLegend(elem, nextColormap, min, max, win, {
          layerId: layer.id,
          id: layer.id,
          name: layer.name || layer.id,
        });
      }
    }
    return;
  }

  if (patch.opacity !== undefined) {
    setPluginLayerOpacity(map, layer, patch.opacity);
  }
}

export function removePluginLayer(map, layer, win = null) {
  if (!layer) return;
  try {
    layer._pluginCleanup?.();
  } catch {}
  if (layer.type === "plugin-wind-barbs") {
    removePluginWindBarbsOverlay(layer.id);
    removeLegend(layer.id || layer.element, win);
  } else if (isCustomPluginLayerType(layer.type)) {
    const lyrIds = Array.isArray(layer._pluginMapLayers) ? layer._pluginMapLayers : [];
    const srcIds = Array.isArray(layer._pluginMapSources) ? layer._pluginMapSources : [];
    for (const id of lyrIds) safeRemoveMapLayer(map, id);
    for (const id of srcIds) safeRemoveMapSource(map, id);
    removeLegend(layer.id || layer.element, win);
  } else if (layer.type === "station") {
    removeStationLayer(map, layer.id);
    removeLegend(layer.id || layer.element, win);
  } else {
    removeContourLayer(map, layer.id, win);
    removeRasterLayer(map, layer.id);
    if (layer.type === "wind") {
      stopWindAnimation(map);
      removeGridWindBarbs(map);
    }
    removeLegend(layer.id || layer.element, win);
  }
  removeLayer(layer.id, win);
}
