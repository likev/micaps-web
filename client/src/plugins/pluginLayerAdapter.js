// pluginLayerAdapter.js - Bridges plugin data (GeoJSON, lon/lat/val points, 2D grids,
// images, raster tiles) into MapLibre GL + MICAPS-Web LayersPanel & Legend.

import { addOrUpdateLayer, removeLayer, syncLayerControlForWindow } from "../ui/layerControl.js";
import { getActiveWindow } from "../ui/tabWindowManager.js";
import { renderContourLayers, removeContourLayer } from "../layers/contourLayer.js";
import { renderGridRaster, removeRasterLayer } from "../layers/rasterLayer.js";
import { renderWindStreamlines, renderGridWindBarbs, stopWindAnimation, removeGridWindBarbs } from "../layers/windLayer.js";
import { updateLegend, removeLegend } from "../ui/legend.js";
import { getHexColor } from "../utils/colormaps.js";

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
  const srcId = `${fullId}-src`;
  const mainLayerId = `${fullId}-lyr`;
  const labelLayerId = `${fullId}-lbl`;
  const visible = opts.visible !== false;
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
    groupId: opts.groupId || `plugin-${pluginId}`,
    visible,
    removable: true,
    color: opts.color || "#58a6ff",
    config: {
      opacity: opts.opacity ?? 0.9,
    },
    _pluginMapLayers: mapLayerIds,
    _pluginMapSources: [srcId],
    _pluginLayerType: layerType,
    _pluginCleanup: clickCleanup,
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
  const points = Array.isArray(opts.points) ? opts.points : [];
  const elementName = opts.element || opts.colormap || "TMP";
  const colormapName = opts.colormap || elementName;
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
      : (Number.isFinite(p.val) ? `${p.val}${opts.unit || ""}` : "");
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

  return addPluginGeoJSONLayer(map, win, pluginId, {
    ...opts,
    type: "circle",
    data: { type: "FeatureCollection", features },
    showLabels: opts.showLabels !== false,
    labelField: "_label",
    colormap: opts.showLegend !== false ? colormapName : null,
    stats: { min, max },
    paint: {
      "circle-radius": opts.radius || 7,
      "circle-color": ["get", "_color"],
      "circle-stroke-width": 1.5,
      "circle-stroke-color": "#ffffff",
      "circle-opacity": opts.opacity ?? 0.95,
      ...(opts.paint || {}),
    },
  });
}

/**
 * Renders a 2D meteorological grid using MICAPS-Web's native contour, raster, wind & legend pipeline.
 */
export function addPluginGridLayer(map, win, pluginId, opts = {}) {
  if (!map) throw new Error("No active map available for addGrid");
  const fullId = makePluginLayerId(pluginId, opts.id || `grid-${Date.now()}`);
  const gridData = normalizePluginGridData(opts.gridData);
  const element = opts.element || "TMP";
  const colormap = opts.colormap || element;
  const render = opts.render || {};
  const visible = opts.visible !== false;
  const isWind = Boolean(opts.isWind || (gridData.u && gridData.v && !gridData.values));
  const showFill = render.showFill !== undefined ? Boolean(render.showFill) : (!isWind && !render.showRaster);
  const showRaster = Boolean(render.showRaster);
  const showLine = render.showLine !== undefined ? Boolean(render.showLine) : !isWind;
  const showLabels = render.showLabels !== undefined ? Boolean(render.showLabels) : showLine;
  const opacity = render.opacity ?? 0.75;
  const lineColor = render.lineColor || "#ffffff";
  const lineWidth = render.lineWidth ?? 1.8;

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
  return type === "plugin-geojson" || type === "plugin-image" || type === "plugin-tile";
}

export function setPluginLayerVisibility(map, layer, visible) {
  if (!map || !layer) return;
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

export function removePluginLayer(map, layer, win = null) {
  if (!layer) return;
  try {
    layer._pluginCleanup?.();
  } catch {}
  if (isCustomPluginLayerType(layer.type)) {
    const lyrIds = Array.isArray(layer._pluginMapLayers) ? layer._pluginMapLayers : [];
    const srcIds = Array.isArray(layer._pluginMapSources) ? layer._pluginMapSources : [];
    for (const id of lyrIds) safeRemoveMapLayer(map, id);
    for (const id of srcIds) safeRemoveMapSource(map, id);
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
