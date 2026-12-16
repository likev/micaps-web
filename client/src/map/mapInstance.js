// mapInstance.js - MapLibre GL map setup with PMTiles integration
import maplibregl from "maplibre-gl";
import * as pmtiles from "pmtiles";
import { getPMTilesStyle, applyBasemapScheme, getBasemapScheme } from "./pmtilesLayers.js";
import { addGraticuleLayers, updateGraticuleScheme } from "./graticule.js";
import { getState } from "../layers/station/stationState.js";

/**
 * Disarms MapLibre GL v5's internal ProjectionErrorMeasurement subsystem.
 *
 * In MapLibre GL JS v5.x (Globe & Vertical-Perspective projections), ProjectionErrorMeasurement
 * runs an offscreen 1x1 GPU readback loop using a WebGL2 PIXEL_PACK_BUFFER (STREAM_READ) and fenceSync
 * to calibrate GPU atan() inaccuracies. On modern browsers (Chrome/Edge ANGLE), rapid re-renders or frame
 * pauses cause subsequent writes into the PBO before the previous fence is read back, invalidating
 * the driver's readback staging shadow copy and emitting:
 *   "performance warning: READ-usage buffer was written, then fenced, but written again before being read back.
 *    This discarded the shadow copy that was created to accelerate readback."
 * (Tracked in MapLibre Issue #7872 and removed upstream in PR #7916).
 *
 * Disarming updateGPUdependent prevents PBO allocation, fence leaks, and shadow-copy invalidation.
 */
export function disarmProjectionErrorMeasurement(projection) {
  if (!projection) return;
  if (typeof projection.updateGPUdependent === "function") {
    projection.updateGPUdependent = () => {};
  }
  if (projection._verticalPerspectiveProjection) {
    disarmProjectionErrorMeasurement(projection._verticalPerspectiveProjection);
  }
  const proto = Object.getPrototypeOf(projection);
  if (proto && typeof proto.updateGPUdependent === "function") {
    proto.updateGPUdependent = () => {};
  }
}

// Auto-patch MapLibre Style prototype once on import
if (typeof maplibregl !== "undefined" && maplibregl?.Style?.prototype?._setProjectionInternal) {
  const origSetProjectionInternal = maplibregl.Style.prototype._setProjectionInternal;
  maplibregl.Style.prototype._setProjectionInternal = function (name) {
    const res = origSetProjectionInternal.call(this, name);
    disarmProjectionErrorMeasurement(this.projection);
    return res;
  };
}

let protocolRegistered = false;
let activeMap = null;

export function ensurePMTilesProtocol() {
  if (!protocolRegistered) {
    const protocol = new pmtiles.Protocol();
    maplibregl.addProtocol("pmtiles", protocol.tile);
    protocolRegistered = true;
  }
}

export const MAP_PROJECTIONS = [
  { id: "mercator", name: "Mercator (2D)", icon: "🗺️" },
  { id: "globe", name: "Globe (3D)", icon: "🌍" },
  { id: "vertical-perspective", name: "Perspective (3D)", icon: "🪐" },
];

export function resolveInitialProjection() {
  try {
    const cfg = (typeof window !== "undefined" ? window.__MICAPS_CONFIG__ : null) || (typeof globalThis !== "undefined" ? globalThis.__MICAPS_CONFIG__ : null);
    if (cfg?.basemap?.projection && (cfg.basemap.projection === "mercator" || cfg.basemap.projection === "globe" || cfg.basemap.projection === "vertical-perspective")) {
      return cfg.basemap.projection;
    }
  } catch {}
  try {
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem("micaps-map-projection") : null;
    if (stored && (stored === "mercator" || stored === "globe" || stored === "vertical-perspective")) return stored;
  } catch {}
  return "mercator";
}

export function cleanScheme(raw) {
  if (!raw) return null;
  const s = String(raw).toLowerCase().trim();
  if (s === "black") return "dark";
  if (s === "dark" || s === "light" || s === "brutalism") return s;
  return null;
}

export function resolveInitialBasemapScheme() {
  try {
    const s = cleanScheme(typeof localStorage !== "undefined" ? localStorage.getItem("micaps-ui-theme") : null);
    if (s) return s;
  } catch {}
  try {
    const s = cleanScheme(typeof localStorage !== "undefined" ? localStorage.getItem("micaps-basemap-scheme") : null);
    if (s) return s;
  } catch {}
  try {
    if (typeof document !== "undefined" && document.documentElement) {
      const s = cleanScheme(document.documentElement.getAttribute("data-theme") || document.documentElement.getAttribute("data-scheme"));
      if (s) return s;
    }
  } catch {}
  try {
    // also check CURRENT_CONFIG if already loaded (dynamic import to avoid circular dep)
    const cfg = typeof window !== "undefined" ? window.__MICAPS_CONFIG__ : null;
    const s = cleanScheme(cfg?.basemap?.scheme || cfg?.theme);
    if (s) return s;
  } catch {}
  if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) {
    return "light";
  }
  return "dark";
}

export function resolvePMTilesUrl(url) {
  const origin = typeof window !== "undefined" && window.location ? window.location.origin : "http://localhost:8088";
  if (typeof url !== "string" || !url.trim()) return `${origin}/map-china.pmtiles`;
  const clean = url.trim();
  if (clean.startsWith("http://") || clean.startsWith("https://")) {
    return clean;
  }
  if (clean.startsWith("/")) {
    return `${origin}${clean}`;
  }
  const filename = clean.endsWith(".pmtiles") ? clean : `${clean}.pmtiles`;
  return `${origin}/${filename}`;
}

export function createMapInstance(containerIdOrEl, options = {}) {
  ensurePMTilesProtocol();

  const pmtilesUrl = resolvePMTilesUrl(options.pmtilesUrl);
  const rawScheme = options.scheme || options.basemapScheme || resolveInitialBasemapScheme();
  const schemeName = cleanScheme(rawScheme) || "dark";
  const projectionType = options.projection || resolveInitialProjection();

  const mapInstance = new maplibregl.Map({
    container: containerIdOrEl,
    style: getPMTilesStyle(pmtilesUrl, schemeName, projectionType),
    center: options.center || [108.0, 34.0],
    zoom: options.zoom || 4.2,
    minZoom: 2,
    maxZoom: 14,
    attributionControl: false,
    keyboard: false,
    preserveDrawingBuffer: options.preserveDrawingBuffer ?? true,
  });

  if (mapInstance.keyboard) {
    mapInstance.keyboard.disable();
  }

  mapInstance.addControl(
    new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }),
    "top-right"
  );

  mapInstance.__styleBootLoaded = false;
  mapInstance.on("load", () => {
    mapInstance.__styleBootLoaded = true;
    const liveScheme = cleanScheme(mapInstance.__basemapScheme) || schemeName;
    addGraticuleLayers(mapInstance, liveScheme);
    if (liveScheme !== schemeName) {
      try { applyBasemapScheme(mapInstance, liveScheme); } catch {}
    }
  });

  mapInstance.on("styledata", () => {
    if (mapInstance.style?.projection) {
      disarmProjectionErrorMeasurement(mapInstance.style.projection);
    }
  });

  // expose scheme and projection helpers on instance
  mapInstance.__basemapScheme = schemeName;
  mapInstance.__mapProjection = projectionType;

  try {
    const state = getState(mapInstance);
    if (state && state.config) {
      state.config.__themeId = schemeName;
    }
  } catch {}

  return mapInstance;
}

export function setBasemapScheme(map, schemeName) {
  const m = map || getActiveMap();
  if (!m) return;
  const targetName = cleanScheme(schemeName) || "dark";
  const scheme = getBasemapScheme(targetName);
  // Record desired scheme immediately so concurrent boot callbacks or renders
  // always observe the latest UI theme.
  m.__basemapScheme = scheme.id;
  const apply = () => {
    const activeId = cleanScheme(m.__basemapScheme) || scheme.id;
    applyBasemapScheme(m, activeId);
    updateGraticuleScheme(m, activeId);
    m.__basemapScheme = activeId;
    try {
      const state = getState(m);
      if (state && state.config) {
        state.config.__themeId = activeId;
        drawStationCanvas(m);
      }
    } catch {}
  };

  // NOTE: MapLibre's isStyleLoaded() returns false whenever ANY tile/GeoJSON
  // source is mid-load even long after the initial "load" event fired. Calling
  // m.once("load", apply) in that state drops the theme update forever. Apply
  // immediately whenever style layers are already mounted or boot has finished.
  const styleReady = Boolean(
    (typeof m.isStyleLoaded === "function" && m.isStyleLoaded()) ||
    m.__styleBootLoaded ||
    (typeof m.getStyle === "function" && Array.isArray(m.getStyle()?.layers) && m.getStyle().layers.length > 0)
  );
  if (styleReady) {
    apply();
  } else if (typeof m.once === "function") {
    m.once("load", apply);
  } else {
    apply();
  }

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("micaps-basemap-scheme", scheme.id);
      localStorage.setItem("micaps-ui-theme", scheme.id);
    }
  } catch {}
  // also persist to CURRENT_CONFIG if available
  try {
    if (typeof window !== "undefined" && window.__MICAPS_CONFIG__) {
      window.__MICAPS_CONFIG__.basemap = { ...(window.__MICAPS_CONFIG__.basemap || {}), scheme: scheme.id };
      window.__MICAPS_CONFIG__.theme = scheme.id;
    }
  } catch {}
}

export function setMapProjection(map, projectionType) {
  const m = map || getActiveMap();
  if (!m) return;
  const proj = projectionType || "mercator";

  const applyProj = () => {
    try {
      if (typeof m.setProjection === "function") {
        m.setProjection({ type: proj });
        if (m.style?.projection) {
          disarmProjectionErrorMeasurement(m.style.projection);
        }
        m.__mapProjection = proj;
        if (typeof m.triggerRepaint === "function") m.triggerRepaint();
        if (typeof m.fire === "function") m.fire("move");
      }
    } catch (err) {
      console.warn("Failed to set projection:", err);
    }
  };

  if (m.isStyleLoaded && m.isStyleLoaded()) {
    applyProj();
  } else {
    m.once("load", applyProj);
  }

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("micaps-map-projection", proj);
    }
  } catch {}
  try {
    if (typeof window !== "undefined" && window.__MICAPS_CONFIG__) {
      window.__MICAPS_CONFIG__.basemap = {
        ...(window.__MICAPS_CONFIG__.basemap || {}),
        projection: proj,
      };
    }
  } catch {}
}

export function getMapProjection(map) {
  const m = map || getActiveMap();
  return m?.__mapProjection || resolveInitialProjection();
}

export function getBasemapSchemeName(map) {
  const m = map || getActiveMap();
  return m?.__basemapScheme || resolveInitialBasemapScheme();
}

export function setActiveMap(map) {
  activeMap = map;
  window.__MAP__ = map;
}

export function getActiveMap() {
  return activeMap || window.__MAP__;
}

export function initMap(containerId = "map-container") {
  const map = createMapInstance(containerId);
  setActiveMap(map);
  map.on("load", () => {
    window.__MAP_LOADED__ = true;
  });
  return map;
}

export function getMap() {
  return getActiveMap();
}
