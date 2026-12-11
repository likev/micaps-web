// pluginWindBarbs.js - Canvas 2D overlay for discrete plugin station/point CMA metric wind barbs
// Uses MICAPS-Web's exact drawWindBarbCanvas symbology, colormaps, theme tokens, and plotScale.

import { drawWindBarbCanvas } from "../layers/station/stationSymbols.js";
import { getHexColor } from "../utils/colormaps.js";
import { getPlotTokens } from "../map/themeTokens.js";

const windBarbControllers = new Map(); // fullLayerId -> controller

function getActiveThemeId(map) {
  if (map?.__basemapScheme) return map.__basemapScheme;
  if (typeof document !== "undefined") {
    return document.documentElement?.getAttribute?.("data-theme") || "dark";
  }
  return "dark";
}

/**
 * Convert meteorological U/V (m/s, eastward/northward) to speed (m/s) and
 * meteorological wind direction (degrees clockwise from North, direction wind blows FROM).
 */
export function uvToSpeedDir(u, v) {
  const speed = Math.hypot(u, v);
  if (speed < 1e-6) return { speed: 0, dir: 0 };
  const dir = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
  return { speed, dir };
}

/**
 * Normalize discrete wind point records ({ lon, lat, speed|val|ws, dir|wd|wind_dir } or { u, v }).
 */
export function normalizeWindBarbPoints(points) {
  const out = [];
  let min = Infinity;
  let max = -Infinity;

  for (const raw of Array.isArray(points) ? points : []) {
    if (!raw || typeof raw !== "object") continue;
    const lon = Number(raw.lon ?? raw.lng ?? raw.longitude);
    const lat = Number(raw.lat ?? raw.latitude);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;

    let speed = Number(raw.speed ?? raw.ws ?? raw.wind_speed ?? raw.windSpeed ?? raw.val ?? raw.value);
    let dir = Number(raw.dir ?? raw.wd ?? raw.wind_dir ?? raw.windDir);
    if ((!Number.isFinite(speed) || !Number.isFinite(dir)) && raw.u !== undefined && raw.v !== undefined) {
      const u = Number(raw.u);
      const v = Number(raw.v);
      if (Number.isFinite(u) && Number.isFinite(v)) {
        const conv = uvToSpeedDir(u, v);
        if (!Number.isFinite(speed)) speed = conv.speed;
        if (!Number.isFinite(dir)) dir = conv.dir;
      }
    }
    if (!Number.isFinite(speed) || speed < 0) continue;
    if (!Number.isFinite(dir)) dir = 0;
    dir = ((dir % 360) + 360) % 360;

    if (speed < min) min = speed;
    if (speed > max) max = speed;

    out.push({
      ...raw,
      lon,
      lat,
      speed,
      val: speed,
      dir,
    });
  }

  if (!Number.isFinite(min)) {
    min = 0;
    max = 20;
  }
  return { points: out, stats: { min, max } };
}

export function renderPluginWindBarbsOverlay(map, fullId, opts = {}) {
  removePluginWindBarbsOverlay(fullId);

  const { points, stats } = normalizeWindBarbPoints(opts.points);
  const state = {
    fullId,
    map,
    points,
    stats,
    visible: opts.visible !== false,
    opacity: opts.opacity ?? 0.95,
    plotScale: Number(opts.plotScale ?? 1.0) || 1.0,
    showLabels: opts.showLabels !== false,
    colorBySpeed: opts.colorBySpeed !== false,
    color: opts.color || null,
    colormap: opts.colormap || "WIND",
    element: opts.element || "WIND",
    unit: opts.unit ?? "",
    minSpacingPx: Number(opts.minSpacingPx ?? 24),
    onFeatureClick: typeof opts.onFeatureClick === "function" ? opts.onFeatureClick : null,
    canvas: null,
    cleanupFns: [],
    lastProjected: [],
  };

  const container = typeof map?.getContainer === "function" ? map.getContainer() : null;
  if (container && typeof document !== "undefined" && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.className = "plugin-wind-barb-canvas";
    canvas.dataset.layerId = fullId;
    canvas.style.position = "absolute";
    canvas.style.top = "0";
    canvas.style.left = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.pointerEvents = "none";
    canvas.style.zIndex = "412";
    container.appendChild(canvas);
    state.canvas = canvas;
  }

  const draw = () => {
    const canvas = state.canvas;
    if (!canvas || !state.map) return;
    if (!state.visible) {
      canvas.style.display = "none";
      state.lastProjected = [];
      return;
    }
    canvas.style.display = "block";
    canvas.style.opacity = String(Math.max(0, Math.min(1, Number(state.opacity))));

    const width = canvas.clientWidth || container?.clientWidth || 0;
    const height = canvas.clientHeight || container?.clientHeight || 0;
    if (width <= 0 || height <= 0) return;

    const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext?.("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const themeId = getActiveThemeId(state.map);
    const tokens = getPlotTokens(themeId);
    const zoom = typeof state.map.getZoom === "function" ? state.map.getZoom() : 6;
    const zoomScale = zoom < 5 ? 0.88 : (zoom < 8 ? 0.98 : 1.08);
    const scale = zoomScale * Math.max(0.6, Math.min(2.0, state.plotScale));

    // Simple screen-space grid decluttering so high-density AWS barbs remain crisp
    const spacing = Math.max(12, state.minSpacingPx * scale);
    const occupied = new Set();
    const projected = [];

    // Prioritize strongest winds first so peak gusts are never decluttered away
    const sorted = [...state.points].sort((a, b) => b.speed - a.speed);

    for (const pt of sorted) {
      if (typeof state.map.project !== "function") continue;
      const px = state.map.project([pt.lon, pt.lat]);
      if (!px || !Number.isFinite(px.x) || !Number.isFinite(px.y)) continue;
      if (px.x < -40 || px.x > width + 40 || px.y < -40 || px.y > height + 40) continue;

      const cellKey = `${Math.floor(px.x / spacing)}:${Math.floor(px.y / spacing)}`;
      if (occupied.has(cellKey)) continue;
      occupied.add(cellKey);

      let barbColor = state.color || tokens?.wind?.color || "#dee2e6";
      if (state.colorBySpeed && !state.color) {
        const hex = getHexColor(pt.speed, state.element, state.colormap, state.stats.min, state.stats.max);
        if (hex && hex !== "rgba(0,0,0,0)") barbColor = hex;
      }

      // Station anchor dot
      ctx.save();
      ctx.beginPath();
      ctx.arc(px.x, px.y, 3.0 * scale, 0, Math.PI * 2);
      ctx.fillStyle = barbColor;
      ctx.fill();
      ctx.strokeStyle = themeId === "light" ? "rgba(255,255,255,0.9)" : "rgba(13,17,23,0.9)";
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();

      // Metric wind barb (anchored cleanly to dot)
      drawWindBarbCanvas(ctx, px.x, px.y, pt.speed, pt.dir, scale, barbColor, themeId, false);

      // Optional value label
      if (state.showLabels) {
        const label = pt.label !== undefined ? String(pt.label) : `${Math.round(pt.speed * 10) / 10}${state.unit}`;
        ctx.save();
        ctx.font = `600 ${Math.round(11 * scale)}px "JetBrains Mono", monospace`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const lx = px.x + 6 * scale;
        const ly = px.y + 8 * scale;
        ctx.lineWidth = 3;
        ctx.strokeStyle = themeId === "light" ? "rgba(255,255,255,0.92)" : "rgba(13,17,23,0.92)";
        ctx.strokeText(label, lx, ly);
        ctx.fillStyle = barbColor;
        ctx.fillText(label, lx, ly);
        ctx.restore();
      }

      projected.push({ pt, x: px.x, y: px.y });
    }
    state.lastProjected = projected;
  };

  if (typeof map?.on === "function") {
    const onMove = () => draw();
    map.on("move", onMove);
    map.on("zoom", onMove);
    map.on("resize", onMove);
    state.cleanupFns.push(() => {
      try { map.off?.("move", onMove); } catch {}
      try { map.off?.("zoom", onMove); } catch {}
      try { map.off?.("resize", onMove); } catch {}
    });

    if (state.onFeatureClick) {
      const onClick = (e) => {
        if (!state.visible || !e?.point || state.lastProjected.length === 0) return;
        let best = null;
        let bestD2 = 18 * 18;
        for (const item of state.lastProjected) {
          const dx = item.x - e.point.x;
          const dy = item.y - e.point.y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= bestD2) {
            bestD2 = d2;
            best = item.pt;
          }
        }
        if (best) {
          try {
            state.onFeatureClick(
              { type: "Feature", geometry: { type: "Point", coordinates: [best.lon, best.lat] }, properties: best },
              [best.lon, best.lat]
            );
          } catch (err) {
            console.warn(`[PluginWindBarbs:${fullId}] onFeatureClick error:`, err);
          }
        }
      };
      map.on("click", onClick);
      state.cleanupFns.push(() => {
        try { map.off?.("click", onClick); } catch {}
      });
    }
  }

  const controller = {
    state,
    draw,
    setVisible(vis) {
      state.visible = Boolean(vis);
      draw();
    },
    setOpacity(op) {
      state.opacity = Math.max(0, Math.min(1, Number(op)));
      draw();
    },
    updateConfig(patch = {}) {
      if (patch.opacity !== undefined) state.opacity = Math.max(0, Math.min(1, Number(patch.opacity)));
      if (patch.plotScale !== undefined) state.plotScale = Number(patch.plotScale) || 1.0;
      if (patch.showLabels !== undefined) state.showLabels = Boolean(patch.showLabels);
      if (patch.colorBySpeed !== undefined) state.colorBySpeed = Boolean(patch.colorBySpeed);
      if (patch.color !== undefined) state.color = patch.color || null;
      if (patch.colormap !== undefined) state.colormap = patch.colormap || "WIND";
      if (patch.minSpacingPx !== undefined) state.minSpacingPx = Number(patch.minSpacingPx) || 24;
      draw();
    },
    destroy() {
      for (const fn of state.cleanupFns) {
        try { fn(); } catch {}
      }
      state.cleanupFns.length = 0;
      if (state.canvas && state.canvas.parentNode) {
        try { state.canvas.parentNode.removeChild(state.canvas); } catch {}
      }
      state.canvas = null;
      state.lastProjected = [];
    },
  };

  windBarbControllers.set(fullId, controller);
  draw();
  return { controller, points, stats };
}

export function getPluginWindBarbsController(fullId) {
  return windBarbControllers.get(fullId) || null;
}

export function removePluginWindBarbsOverlay(fullId) {
  const existing = windBarbControllers.get(fullId);
  if (existing) {
    existing.destroy();
    windBarbControllers.delete(fullId);
  }
}
