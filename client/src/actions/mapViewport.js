// mapViewport.js - Svelte action for mounting and tearing down a MapLibre instance
import { createMapInstance, setActiveMap } from "../map/mapInstance.js";
import { createCanvas2DMapFallback } from "../map/canvas2dMapFallback.js";
import { setMapInstance } from "../lib/stores/tabs.svelte.js";

export function mapViewport(node, options = {}) {
  let winId = options.winId || "default";
  let isVisible = options.isVisible !== false;
  let map = null;

  try {
    map = createMapInstance(node, options);
  } catch (err) {
    console.warn("[mapViewport] WebGL map unavailable, falling back to Canvas2D renderer:", err?.message || err);
    try {
      map = createCanvas2DMapFallback(node, options);
    } catch (fallbackErr) {
      console.error("[mapViewport] Canvas2D fallback failed:", fallbackErr);
    }
  }
  if (map) {
    setMapInstance(winId, map);
    if (options.isActive) {
      setActiveMap(map);
    }
    if (typeof options.onMapCreated === "function") {
      options.onMapCreated(map);
    }
  }

  const resizeObserver = new ResizeObserver(() => {
    if (map && typeof map.resize === "function") {
      try {
        map.resize();
      } catch {}
    }
  });
  resizeObserver.observe(node);

  return {
    destroy() {
      resizeObserver.disconnect();
      if (typeof options.onMapDestroyed === "function") {
        options.onMapDestroyed(map);
      }
      setMapInstance(winId, null);
      if (map && typeof map.remove === "function") {
        try {
          map.remove();
        } catch {}
      }
      map = null;
    },
    update(newOptions) {
      if (newOptions.winId && newOptions.winId !== winId) {
        setMapInstance(winId, null);
        winId = newOptions.winId;
        setMapInstance(winId, map);
      }
      if (newOptions.isActive && map) {
        setActiveMap(map);
      }
      if (newOptions.isVisible !== undefined && newOptions.isVisible !== isVisible) {
        isVisible = newOptions.isVisible;
        if (isVisible && map && typeof map.resize === "function") {
          const scheduleResize = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
          scheduleResize(() => {
            try { map.resize(); } catch {}
          });
        }
      }
    },
  };
}
