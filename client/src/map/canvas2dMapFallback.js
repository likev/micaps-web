// canvas2dMapFallback.js - Lightweight Canvas2D Mercator map fallback when WebGL is unavailable
// (e.g. tinybrowser headless testing or GPU-less remote desktop workstations).
// Implements the MapLibre GL Map interface subset used by MICAPS-Web layers so station plots,
// wind barbs/streamlines, contours/isobands, raster images, and plugins work without WebGL.

const DEFAULT_CENTER = [105.0, 35.0];
const DEFAULT_ZOOM = 3.8;

function mercatorY(lat) {
  const clamped = Math.max(-85, Math.min(85, lat));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function invMercatorY(y) {
  return ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
}

function evalColorExpr(expr, props = {}, fallback = "#58a6ff") {
  if (typeof expr === "string") return expr;
  if (!Array.isArray(expr)) return fallback;
  const op = expr[0];
  if (op === "get") {
    const v = props?.[expr[1]];
    return typeof v === "string" && v ? v : fallback;
  }
  if (op === "coalesce") {
    for (let i = 1; i < expr.length; i++) {
      const r = evalColorExpr(expr[i], props, null);
      if (r) return r;
    }
    return fallback;
  }
  if (op === "case") {
    // ["case", ["to-boolean", ["get", "isBold"]], boldVal, normalVal]
    const cond = expr[1];
    let truthy = false;
    if (Array.isArray(cond) && cond[0] === "to-boolean" && Array.isArray(cond[1]) && cond[1][0] === "get") {
      truthy = Boolean(props?.[cond[1][1]]);
    } else if (Array.isArray(cond) && cond[0] === "get") {
      truthy = Boolean(props?.[cond[1]]);
    }
    return truthy ? evalColorExpr(expr[2], props, fallback) : evalColorExpr(expr[3], props, fallback);
  }
  return fallback;
}

function evalNumberExpr(expr, props = {}, fallback = 1.5) {
  if (typeof expr === "number" && Number.isFinite(expr)) return expr;
  if (!Array.isArray(expr)) return fallback;
  if (expr[0] === "case") {
    const cond = expr[1];
    let truthy = false;
    if (Array.isArray(cond) && cond[0] === "to-boolean" && Array.isArray(cond[1]) && cond[1][0] === "get") {
      truthy = Boolean(props?.[cond[1][1]]);
    } else if (Array.isArray(cond) && cond[0] === "get") {
      truthy = Boolean(props?.[cond[1]]);
    }
    const chosen = truthy ? expr[2] : expr[3];
    return typeof chosen === "number" ? chosen : fallback;
  }
  if (expr[0] === "interpolate") {
    const last = expr[expr.length - 1];
    return typeof last === "number" ? last : fallback;
  }
  return fallback;
}

export function createCanvas2DMapFallback(container, options = {}) {
  const canvas = document.createElement("canvas");
  canvas.className = "maplibregl-canvas micaps-canvas2d-fallback";
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto;";
  container.appendChild(canvas);

  let center = Array.isArray(options.center) ? [...options.center] : [...DEFAULT_CENTER];
  let zoom = typeof options.zoom === "number" ? options.zoom : DEFAULT_ZOOM;
  let width = container.clientWidth || 1000;
  let height = container.clientHeight || 650;
  canvas.width = width;
  canvas.height = height;

  const sources = new Map();
  const layers = [];
  const layersById = new Map();
  const imageCache = new Map();
  const handlers = new Map();
  let renderQueued = false;
  let destroyed = false;

  const emit = (ev, payload = {}) => {
    const list = handlers.get(ev);
    if (!list || list.length === 0) return;
    for (const entry of [...list]) {
      try {
        entry.cb(payload);
      } catch {}
      if (entry.once) {
        const idx = list.indexOf(entry);
        if (idx >= 0) list.splice(idx, 1);
      }
    }
  };

  const scale = () => (256 * Math.pow(2, zoom)) / (2 * Math.PI);

  const project = (lngLat) => {
    const lng = Array.isArray(lngLat) ? Number(lngLat[0]) : Number(lngLat?.lng ?? lngLat?.lon ?? 0);
    const lat = Array.isArray(lngLat) ? Number(lngLat[1]) : Number(lngLat?.lat ?? 0);
    const s = scale();
    const x = width / 2 + ((lng - center[0]) * Math.PI / 180) * s;
    const y = height / 2 - (mercatorY(lat) - mercatorY(center[1])) * s;
    return { x, y };
  };

  const unproject = (pt) => {
    const px = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.x ?? 0);
    const py = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.y ?? 0);
    const s = scale();
    const lng = center[0] + (((px - width / 2) / s) * 180) / Math.PI;
    const lat = invMercatorY(mercatorY(center[1]) - (py - height / 2) / s);
    return { lng, lat };
  };

  const getBounds = () => {
    const sw = unproject([0, height]);
    const ne = unproject([width, 0]);
    const west = Math.max(-180, Math.min(180, sw.lng));
    const east = Math.max(-180, Math.min(180, ne.lng));
    const south = Math.max(-85, Math.min(85, sw.lat));
    const north = Math.max(-85, Math.min(85, ne.lat));
    return {
      getWest: () => west,
      getEast: () => east,
      getSouth: () => south,
      getNorth: () => north,
      toArray: () => [[west, south], [east, north]],
    };
  };

  function scheduleRender() {
    if (destroyed || renderQueued) return;
    renderQueued = true;
    const run = () => {
      renderQueued = false;
      if (!destroyed) renderFrame();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function renderFrame() {
    const ctx = canvas.getContext?.("2d");
    if (!ctx) return;
    width = container.clientWidth || width || 1000;
    height = container.clientHeight || height || 650;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const scheme = map.__basemapScheme || (document?.documentElement?.getAttribute("data-theme") === "light" ? "light" : "dark");
    const isLight = scheme === "light" || scheme === "brutalism";

    // Background + subtle graticule
    ctx.fillStyle = isLight ? "#eef2f6" : "#0b111b";
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.strokeStyle = isLight ? "rgba(70, 90, 115, 0.18)" : "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    ctx.font = "10px monospace";
    ctx.fillStyle = isLight ? "rgba(55, 75, 95, 0.6)" : "rgba(148, 163, 184, 0.48)";
    for (let lon = 60; lon <= 150; lon += 10) {
      const p1 = project([lon, 60]);
      const p2 = project([lon, 0]);
      ctx.beginPath();
      ctx.moveTo(p1.x, 0);
      ctx.lineTo(p2.x, height);
      ctx.stroke();
      if (p1.x > 16 && p1.x < width - 30) ctx.fillText(`${lon}°E`, p1.x + 3, height - 8);
    }
    for (let lat = 10; lat <= 60; lat += 10) {
      const p = project([105, lat]);
      ctx.beginPath();
      ctx.moveTo(0, p.y);
      ctx.lineTo(width, p.y);
      ctx.stroke();
      if (p.y > 14 && p.y < height - 14) ctx.fillText(`${lat}°N`, 8, p.y - 3);
    }
    ctx.restore();

    // Render all visible layers in order
    for (const lyr of layers) {
      if (lyr.layout?.visibility === "none") continue;
      const src = sources.get(lyr.source);
      if (!src) continue;

      if (lyr.type === "raster" && src.type === "image" && src.url && Array.isArray(src.coordinates) && src.coordinates.length === 4) {
        const img = imageCache.get(src.url);
        if (img && img.complete && img.naturalWidth > 0) {
          const nw = project(src.coordinates[0]);
          const se = project(src.coordinates[2]);
          ctx.save();
          ctx.globalAlpha = Number(lyr.paint?.["raster-opacity"] ?? 0.85);
          ctx.drawImage(img, nw.x, nw.y, se.x - nw.x, se.y - nw.y);
          ctx.restore();
        }
        continue;
      }

      const fc = src._data || src.data;
      const features = Array.isArray(fc?.features) ? fc.features : [];
      if (features.length === 0) continue;

      if (lyr.type === "fill") {
        const alpha = Number(lyr.paint?.["fill-opacity"] ?? 0.6);
        ctx.save();
        ctx.globalAlpha = alpha;
        for (const f of features) {
          const color = evalColorExpr(lyr.paint?.["fill-color"], f.properties, "#388bfd");
          ctx.fillStyle = color;
          const geom = f.geometry;
          if (!geom) continue;
          const polys = geom.type === "Polygon" ? [geom.coordinates] : (geom.type === "MultiPolygon" ? geom.coordinates : []);
          for (const poly of polys) {
            ctx.beginPath();
            for (const ring of poly) {
              for (let i = 0; i < ring.length; i++) {
                const pt = project(ring[i]);
                if (i === 0) ctx.moveTo(pt.x, pt.y);
                else ctx.lineTo(pt.x, pt.y);
              }
              ctx.closePath();
            }
            ctx.fill("evenodd");
          }
        }
        ctx.restore();
      } else if (lyr.type === "line") {
        const alpha = Number(lyr.paint?.["line-opacity"] ?? 0.92);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (const f of features) {
          ctx.strokeStyle = evalColorExpr(lyr.paint?.["line-color"], f.properties, isLight ? "#1f2937" : "#ffffff");
          ctx.lineWidth = evalNumberExpr(lyr.paint?.["line-width"], f.properties, 1.5);
          const geom = f.geometry;
          if (!geom) continue;
          const lines = geom.type === "LineString" ? [geom.coordinates] : (geom.type === "MultiLineString" ? geom.coordinates : []);
          for (const line of lines) {
            if (line.length < 2) continue;
            ctx.beginPath();
            for (let i = 0; i < line.length; i++) {
              const pt = project(line[i]);
              if (i === 0) ctx.moveTo(pt.x, pt.y);
              else ctx.lineTo(pt.x, pt.y);
            }
            ctx.stroke();
          }
        }
        ctx.restore();
      } else if (lyr.type === "circle") {
        ctx.save();
        for (const f of features) {
          if (f.geometry?.type !== "Point") continue;
          const pt = project(f.geometry.coordinates);
          const r = evalNumberExpr(lyr.paint?.["circle-radius"], f.properties, 6);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.fillStyle = evalColorExpr(lyr.paint?.["circle-color"], f.properties, "#58a6ff");
          ctx.fill();
          ctx.strokeStyle = evalColorExpr(lyr.paint?.["circle-stroke-color"], f.properties, "#ffffff");
          ctx.lineWidth = Number(lyr.paint?.["circle-stroke-width"] ?? 1.2);
          ctx.stroke();
        }
        ctx.restore();
      } else if (lyr.type === "symbol") {
        ctx.save();
        const textColor = evalColorExpr(lyr.paint?.["text-color"], {}, isLight ? "#111827" : "#ffffff");
        const haloColor = evalColorExpr(lyr.paint?.["text-halo-color"], {}, isLight ? "#ffffff" : "rgba(0,0,0,0.85)");
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        let drawn = 0;
        for (const f of features) {
          if (drawn > 180) break;
          const props = f.properties || {};
          const rawLabel = props.label ?? props.value ?? props._label ?? "";
          if (rawLabel === "" || rawLabel === null || rawLabel === undefined) continue;
          let coord = null;
          if (f.geometry?.type === "Point") coord = f.geometry.coordinates;
          else if (f.geometry?.type === "LineString" && f.geometry.coordinates.length >= 2) {
            coord = f.geometry.coordinates[Math.floor(f.geometry.coordinates.length / 2)];
          }
          if (!coord) continue;
          const pt = project(coord);
          if (pt.x < 10 || pt.x > width - 10 || pt.y < 10 || pt.y > height - 10) continue;
          const sz = evalNumberExpr(lyr.layout?.["text-size"], props, 12);
          ctx.font = `${props.isBold ? "700" : "600"} ${sz}px sans-serif`;
          ctx.lineWidth = 3;
          ctx.strokeStyle = haloColor;
          ctx.strokeText(String(rawLabel), pt.x, pt.y);
          ctx.fillStyle = textColor;
          ctx.fillText(String(rawLabel), pt.x, pt.y);
          drawn++;
        }
        ctx.restore();
      }
    }
  }

  function loadSourceImage(src) {
    if (!src.url || typeof Image === "undefined") return;
    if (imageCache.has(src.url)) return;
    const img = new Image();
    img.onload = () => scheduleRender();
    img.src = src.url;
    imageCache.set(src.url, img);
  }

  const map = {
    _loaded: true,
    _isCanvas2DFallback: true,
    __basemapScheme: "dark",
    __mapProjection: "mercator",
    getContainer: () => container,
    getCanvas: () => canvas,
    isStyleLoaded: () => true,
    loaded: () => true,
    project,
    unproject,
    getBounds,
    getCenter: () => ({ lng: center[0], lat: center[1] }),
    getZoom: () => zoom,
    getPitch: () => 0,
    getBearing: () => 0,
    setCenter(c) {
      center = Array.isArray(c) ? [Number(c[0]), Number(c[1])] : [Number(c.lng), Number(c.lat)];
      scheduleRender();
      emit("move");
      emit("moveend");
    },
    setZoom(z) {
      zoom = Number(z);
      scheduleRender();
      emit("zoom");
      emit("zoomend");
      emit("moveend");
    },
    flyTo(opts = {}) {
      if (opts.center) center = Array.isArray(opts.center) ? [Number(opts.center[0]), Number(opts.center[1])] : [Number(opts.center.lng), Number(opts.center.lat)];
      if (opts.zoom !== undefined) zoom = Number(opts.zoom);
      scheduleRender();
      emit("move");
      emit("moveend");
    },
    jumpTo(opts = {}) {
      this.flyTo(opts);
    },
    easeTo(opts = {}) {
      this.flyTo(opts);
    },
    resize() {
      scheduleRender();
      emit("resize");
    },
    setProjection(p) {
      map.__mapProjection = typeof p === "string" ? p : (p?.type || "mercator");
    },
    getStyle() {
      return {
        layers: layers.map((l) => ({ ...l })),
        sources: Object.fromEntries(sources.entries()),
      };
    },
    getSource(id) {
      return sources.get(id) || null;
    },
    addSource(id, def = {}) {
      const src = {
        ...def,
        _data: def.data,
        setData(d) {
          this.data = d;
          this._data = d;
          scheduleRender();
        },
        updateImage(next = {}) {
          if (next.url) this.url = next.url;
          if (next.coordinates) this.coordinates = next.coordinates;
          loadSourceImage(this);
          scheduleRender();
        },
      };
      sources.set(id, src);
      if (src.type === "image") loadSourceImage(src);
      scheduleRender();
    },
    removeSource(id) {
      sources.delete(id);
      scheduleRender();
    },
    getLayer(id) {
      return layersById.get(id) || null;
    },
    addLayer(def, beforeId) {
      const lyr = { ...def, layout: { ...(def.layout || {}) }, paint: { ...(def.paint || {}) } };
      layersById.set(lyr.id, lyr);
      const bIdx = beforeId ? layers.findIndex((l) => l.id === beforeId) : -1;
      if (bIdx >= 0) layers.splice(bIdx, 0, lyr);
      else layers.push(lyr);
      scheduleRender();
    },
    removeLayer(id) {
      layersById.delete(id);
      const idx = layers.findIndex((l) => l.id === id);
      if (idx >= 0) layers.splice(idx, 1);
      scheduleRender();
    },
    moveLayer(id, beforeId) {
      const idx = layers.findIndex((l) => l.id === id);
      if (idx < 0) return;
      const [lyr] = layers.splice(idx, 1);
      const bIdx = beforeId ? layers.findIndex((l) => l.id === beforeId) : -1;
      if (bIdx >= 0) layers.splice(bIdx, 0, lyr);
      else layers.push(lyr);
      scheduleRender();
    },
    setLayoutProperty(id, prop, val) {
      const lyr = layersById.get(id);
      if (lyr) {
        if (!lyr.layout) lyr.layout = {};
        lyr.layout[prop] = val;
        scheduleRender();
      }
    },
    setPaintProperty(id, prop, val) {
      const lyr = layersById.get(id);
      if (lyr) {
        if (!lyr.paint) lyr.paint = {};
        lyr.paint[prop] = val;
        scheduleRender();
      }
    },
    on(ev, layerOrCb, maybeCb) {
      const cb = typeof layerOrCb === "function" ? layerOrCb : maybeCb;
      if (typeof cb !== "function") return;
      if (!handlers.has(ev)) handlers.set(ev, []);
      handlers.get(ev).push({ cb, once: false });
    },
    once(ev, layerOrCb, maybeCb) {
      const cb = typeof layerOrCb === "function" ? layerOrCb : maybeCb;
      if (typeof cb !== "function") return;
      if (ev === "load" || ev === "style.load" || ev === "idle") {
        setTimeout(() => { try { cb({}); } catch {} }, 0);
        return;
      }
      if (!handlers.has(ev)) handlers.set(ev, []);
      handlers.get(ev).push({ cb, once: true });
    },
    off(ev, layerOrCb, maybeCb) {
      const cb = typeof layerOrCb === "function" ? layerOrCb : maybeCb;
      const list = handlers.get(ev);
      if (!list) return;
      handlers.set(ev, list.filter((e) => e.cb !== cb));
    },
    remove() {
      destroyed = true;
      handlers.clear();
      sources.clear();
      layers.length = 0;
      layersById.clear();
      try { canvas.remove(); } catch {}
    },
  };

  setTimeout(() => {
    if (!destroyed) {
      renderFrame();
      emit("style.load");
      emit("load");
    }
  }, 0);

  return map;
}
