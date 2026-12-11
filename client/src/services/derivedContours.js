// derivedContours.js - Observation station plot loading and objective analysis derived contours
import { getActiveWindow } from "../ui/tabWindowManager.js";
import { getLayerById, addOrUpdateLayer, removeLayer, getLayersForWindow, syncLayerControlForWindow } from "../ui/layerControl.js";
import { triggerStationStreamlines, triggerRasterOverlay } from "../ui/layerActions.js";
import { renderStationWeatherPlots } from "../layers/stationLayer.js";
import { removeContourLayer } from "../layers/contourLayer.js";
import { stopWindAnimation, removeGridWindBarbs } from "../layers/windLayer.js";
import { removeRasterLayer } from "../layers/rasterLayer.js";
import { analyzeAndRenderSoundingContours, analyzeAndRenderSoundingElementContour } from "../layers/soundingAnalysis.js";
import { analyzeAndRenderSurfaceContours } from "../layers/surfaceAnalysis.js";
import { fetchStationObservations } from "../api/catalogApi.js";
import { updateLegend, removeLegend } from "../ui/legend.js";
import { schedulePrefetch } from "./prefetchService.js";
import { showErrorToast } from "../ui/toast.js";
import { appState } from "../store/appState.js";
import { resolveLayerTime, parseTimestamp, getReferenceNowMs } from "../utils/timeResolver.js";

export async function renderSoundingDerivedContoursForStation(map, stations, curLevel, activeGroup, win, stationLayerId) {
  if (!curLevel || activeGroup?.id === "composite-tlogp" || activeGroup?.hasLevel === false) return;
  const groupDerived = activeGroup?.layers?.filter((l) => l.type === "contour" && l.model === "UPPER_AIR" && Boolean(l.derivedFrom)) || [];
  // Core contours must not starve: presets no longer pre-declare HGT/TMP, so
  // once any dynamic layer (e.g. DTD) lands in activeGroup, the default-only
  // fallback below is bypassed and HGT/TMP would never render — neither fresh
  // (new split windows) nor on steps (stale map data). Backfill the missing
  // core elements locally (never persisted); the loop below then renders them
  // with the same visibility/snapshot/legend handling as declared layers.
  // Eye-hidden entries stay hidden (they are present, just invisible); only
  // genuinely absent elements are backfilled.
  if (groupDerived.length > 0) {
    for (const defElem of ["HGT", "TMP"]) {
      if (!groupDerived.some((l) => (l.element || "").toUpperCase() === defElem)) {
        groupDerived.push({
          id: `contour-sounding-${defElem.toLowerCase()}-${curLevel}`,
          type: "contour",
          model: "UPPER_AIR",
          element: defElem,
          level: curLevel,
          derivedFrom: stationLayerId,
          render: {},
        });
      }
    }
  }
  if (groupDerived.length > 0) {
    for (const cLayer of groupDerived) {
      try {
        const elem = (cLayer.element || "HGT").toUpperCase();
        const targetId = cLayer.id || `contour-sounding-${elem.toLowerCase()}-${curLevel}`;
        const existingDerived = getLayerById(targetId, win);
        // Visibility comes from the live store, else an EXACT-id snapshot,
        // else the preset entry. A model+element fallback snapshot must never
        // decide visibility: snapshots are remapped per level, so a stale
        // cross-level entry (e.g. after a discarded level step) would
        // otherwise resurrect eye-hidden state on an unrelated window/level.
        // The fallback below is still used for config/palette inheritance.
        const snapExact = win?.derivedContourSnapshots?.find((s) => s.id === targetId);
        const snap = snapExact || win?.derivedContourSnapshots?.find((s) => s.model === "UPPER_AIR" && s.element === elem);
        const cfg = { ...(cLayer.render || cLayer.config || {}) };
        cfg.layerId = targetId;
        cfg.derivedFrom = cLayer.derivedFrom || stationLayerId;
        const isVisible = existingDerived ? (existingDerived.visible !== false) : (snapExact ? snapExact.visible !== false : cLayer.visible !== false);
        cfg.visible = isVisible;
        if (snap?.config) Object.assign(cfg, snap.config);
        if (existingDerived?.config) Object.assign(cfg, existingDerived.config);
        // Re-assert identity/visibility AFTER the merges: snapshots embed the
        // previous level's layerId/visible inside config (buildContourLayerMeta
        // bakes them into renderOptions), which would otherwise resurrect stale
        // ids and un-hide eye-hidden layers on level steps and fresh reloads.
        const cursorTime = win?.wallClockCursor ||
          (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
          (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
          getReferenceNowMs();
        const stationLayer = getLayerById(stationLayerId, win);
        const rawSamples = stationLayer?.sampleTimes || cLayer.sampleTimes || (!activeGroup?.isOverlay ? win?._obsTimeline?.files : undefined);
        const sampleTimes = Array.isArray(rawSamples) ? [...rawSamples].sort((a, b) => a.localeCompare(b)) : rawSamples;
        const cResolved = resolveLayerTime({
          ...cLayer,
          policy: cLayer.policy || stationLayer?.policy || (activeGroup?.isOverlay ? "hold" : undefined),
          sampleTimes,
        }, cursorTime);
        cLayer.resolved = cResolved;

        cfg.layerId = targetId;
        cfg.visible = isVisible;
        cfg.derivedFrom = cLayer.derivedFrom || stationLayerId;
        cfg.groupId = cLayer.groupId || cLayer._sourceGroupId || stationLayer?.groupId || stationLayer?._sourceGroupId || activeGroup?.focusedGroupId || activeGroup?.id;
        cfg.sampleTimes = sampleTimes;
        cfg.resolved = cResolved;
        cfg.status = cResolved.status;
        cfg.isSoftStale = cResolved.status === "soft-stale";
        cfg.isHardStale = cResolved.isHardStale;
        cfg.obsTime = cResolved.sampleFile || win?.obsTime;
        cfg.file = cResolved.sampleFile || win?.obsTime;
        if (existingDerived?.colormap) cfg.colormap = existingDerived.colormap;
        else if (snap?.colormap) cfg.colormap = snap.colormap;
        if (cfg.lineColor == null && existingDerived?.color) cfg.lineColor = existingDerived.color;
        else if (snap?.color) cfg.lineColor = snap.color;
        // Explicit built-in reset (palettePath null/empty) must drop stale
        // palette: keys inherited from snap/existing so timeline chips don't
        // resurrect the old custom palette.
        if (!cfg.palettePath && typeof cfg.colormap === "string" && cfg.colormap.startsWith("palette:")) {
          cfg.colormap = elem;
        }

        if (cfg.palettePath) {
          const paletteKey = `palette:${targetId}`;
          try {
            const { loadXMLPalette } = await import("../utils/paletteLoader.js");
            const { setColormaps, COLORMAPS } = await import("../utils/colormaps.js");
            const stops = await loadXMLPalette(cfg.palettePath);
            if (stops) {
              setColormaps({ ...COLORMAPS, [paletteKey]: stops });
              cfg.colormap = paletteKey;
            }
          } catch {}
        }

        let targetStations = stations;
        if (cLayer.path && cLayer.path.includes("/api/derived/")) {
          try {
            const derivedStn = await fetchStationObservations(cLayer.path, cResolved?.sampleFile || win?.obsTime || "");
            if (derivedStn && Array.isArray(derivedStn.features) && derivedStn.features.length >= 3) {
              targetStations = derivedStn;
            }
          } catch (e) {
            console.warn(`[derivedContours] Failed to fetch derived stations for ${cLayer.path}:`, e);
          }
        }

        analyzeAndRenderSoundingElementContour(map, targetStations, curLevel, elem, cfg, win);
        const renderedLayer = getLayersForWindow(win).find((l) => l.id === targetId);
        if (renderedLayer && (renderedLayer.config?.showRaster || cLayer.render?.showRaster) && isVisible) {
          await triggerRasterOverlay(map, renderedLayer, win);
        }
        const hasShading = isVisible && (Boolean(renderedLayer?.config?.showFill ?? cfg.showFill) || Boolean(renderedLayer?.config?.showRaster ?? cLayer.render?.showRaster));
        if (hasShading) {
          const colormap = renderedLayer?.colormap || cfg.colormap || elem;
          updateLegend(elem, colormap, renderedLayer?.gridData?.stats?.min, renderedLayer?.gridData?.stats?.max, win, {
            layerId: targetId,
            id: targetId,
            name: cLayer.name,
            resolved: cResolved,
            status: cResolved.status,
            isSoftStale: cResolved.status === "soft-stale",
            isHardStale: cResolved.isHardStale,
          });
        } else {
          removeLegend(targetId || elem, win);
        }
      } catch (err) {
        console.warn(`[Main] Sounding derived contour failed for ${cLayer.element}:`, err);
      }
    }
  } else {
    const winLayers = getLayersForWindow(win);
    let activeUpperContours = winLayers.filter((l) => l.type === "contour" && l.model === "UPPER_AIR");
    if (activeUpperContours.length === 0 && Array.isArray(win?.derivedContourSnapshots)) {
      activeUpperContours = win.derivedContourSnapshots.filter((l) => l.model === "UPPER_AIR");
    }
    if (activeUpperContours.length > 0) {
      for (const cLayer of activeUpperContours) {
        try {
          const elem = (cLayer.element || "HGT").toUpperCase();
          const targetId = cLayer.id || `contour-sounding-${elem.toLowerCase()}-${curLevel}`;
          const existingDerived = getLayerById(targetId, win);
          // Same exact-id visibility rule as above; fallback only for config.
          const snapExact = win?.derivedContourSnapshots?.find((s) => s.id === targetId);
          const snap = snapExact || win?.derivedContourSnapshots?.find((s) => s.model === "UPPER_AIR" && s.element === elem);
          const isVisible = existingDerived ? (existingDerived.visible !== false) : (snapExact ? snapExact.visible !== false : cLayer.visible !== false);
          const cfg = { ...(cLayer.config || {}), visible: isVisible, layerId: targetId };
          if (snap?.config) Object.assign(cfg, snap.config);
          if (existingDerived?.config) Object.assign(cfg, existingDerived.config);
          // Re-assert: win-layer/snapshot configs embed a stale layerId/visible
          // (baked into renderOptions at creation); keep this level's values.
          cfg.layerId = targetId;
          cfg.visible = isVisible;
          cfg.policy = cLayer.policy;
          cfg.tolerance = cLayer.tolerance;
          cfg.offset = cLayer.offset;
          const stnLayerForFallback = getLayerById(stationLayerId, win);
          cfg.sampleTimes = stnLayerForFallback?.sampleTimes || cLayer.sampleTimes;
          cfg.obsTime = stnLayerForFallback?.file || win?.obsTime;
          cfg.file = stnLayerForFallback?.file || win?.obsTime;
          cfg.groupId = cLayer.groupId || cLayer._sourceGroupId || stnLayerForFallback?.groupId || activeGroup?.focusedGroupId || activeGroup?.id;
          if (existingDerived?.colormap) cfg.colormap = existingDerived.colormap;
          else if (snap?.colormap) cfg.colormap = snap.colormap;
          if (cfg.lineColor == null && existingDerived?.color) cfg.lineColor = existingDerived.color;
          else if (snap?.color) cfg.lineColor = snap.color;
          if (!cfg.palettePath && typeof cfg.colormap === "string" && cfg.colormap.startsWith("palette:")) {
            cfg.colormap = elem;
          }

          if (cfg.palettePath) {
            const paletteKey = `palette:${targetId}`;
            try {
              const { loadXMLPalette } = await import("../utils/paletteLoader.js");
              const { setColormaps, COLORMAPS } = await import("../utils/colormaps.js");
              const stops = await loadXMLPalette(cfg.palettePath);
              if (stops) {
                setColormaps({ ...COLORMAPS, [paletteKey]: stops });
                cfg.colormap = paletteKey;
              }
            } catch {}
          }

          let targetStations = stations;
          if (cLayer.path && cLayer.path.includes("/api/derived/")) {
            try {
              const derivedStn = await fetchStationObservations(cLayer.path, win?.obsTime || "");
              if (derivedStn && Array.isArray(derivedStn.features) && derivedStn.features.length >= 3) {
                targetStations = derivedStn;
              }
            } catch (e) {
              console.warn(`[derivedContours] Failed to fetch derived stations for ${cLayer.path}:`, e);
            }
          }

          analyzeAndRenderSoundingElementContour(map, targetStations, curLevel, elem, cfg, win);
          const renderedLayer = getLayersForWindow(win).find((l) => l.id === targetId);
          if (renderedLayer && (renderedLayer.config?.showRaster || cLayer.config?.showRaster) && isVisible) {
            await triggerRasterOverlay(map, renderedLayer, win);
          }
          const hasShading = isVisible && (Boolean(renderedLayer?.config?.showFill ?? cfg.showFill) || Boolean(renderedLayer?.config?.showRaster ?? cLayer.config?.showRaster));
          if (hasShading) {
            const colormap = renderedLayer?.colormap || cfg.colormap || elem;
            updateLegend(elem, colormap, renderedLayer?.gridData?.stats?.min, renderedLayer?.gridData?.stats?.max, win, {
              layerId: targetId,
              id: targetId,
              name: cLayer.name,
              resolved: renderedLayer?.resolved,
              status: renderedLayer?.status,
              isSoftStale: renderedLayer?.isSoftStale,
              isHardStale: renderedLayer?.isHardStale,
              isDesync: renderedLayer?.isDesync,
            });
          } else {
            removeLegend(targetId || elem, win);
          }
        } catch (err) {
          console.warn(`[Main] Sounding active contour failed for ${cLayer.element}:`, err);
        }
      }
    } else {
      const stationLayer = getLayerById(stationLayerId, win);
      const stnGroupId = stationLayer?.groupId || stationLayer?._sourceGroupId || activeGroup?.focusedGroupId || activeGroup?.id;
      analyzeAndRenderSoundingContours(map, stations, curLevel, {
        groupId: stnGroupId,
        derivedFrom: stationLayerId,
        sampleTimes: stationLayer?.sampleTimes,
        file: stationLayer?.file || win?.obsTime,
        obsTime: stationLayer?.obsTime || stationLayer?.file || win?.obsTime,
      }, win);
    }
  }
  if (win?.derivedContourSnapshots) win.derivedContourSnapshots = null;
}

export function shouldAutoDeriveDefaultSLP(stationLayer) {
  if (!stationLayer) return true;
  const str = `${stationLayer?.path || ""} ${stationLayer?.element || ""} ${stationLayer?.id || ""} ${stationLayer?.name || ""}`.toUpperCase();
  const isSpecializedWithoutSLP =
    str.includes("SNOW_DEPTH") ||
    str.includes("SNOD") ||
    str.includes("PRES_CHANGE_3H") ||
    str.includes("PRES_CHANGE_24H") ||
    str.includes("HORIZONTAL_VISIBILITY") ||
    str.includes("VISIBILITY_1MIN") ||
    str.includes("VIS_1MIN") ||
    str.includes("AMV");
  return !isSpecializedWithoutSLP;
}

export async function renderSurfaceDerivedContoursForStation(map, stations, activeGroup, win, stationLayerId) {
  const groupDerived = activeGroup?.layers?.filter((l) =>
    l.type === "contour" && l.model === "SURFACE" && Boolean(l.derivedFrom) &&
    (l.derivedFrom === stationLayerId || (!l.derivedFrom && !activeGroup.layers.some((other) => other.type === "station" && other.id !== stationLayerId)))
  ) || [];
  if (groupDerived.length > 0) {
    for (const cLayer of groupDerived) {
      try {
        const elem = (cLayer.element || "SLP").toUpperCase();
        const isDefaultParent = !cLayer.derivedFrom || cLayer.derivedFrom === "surface-obs" || cLayer.derivedFrom === "station-surface" || cLayer.derivedFrom === "surface" || cLayer.derivedFrom === "default";
        const targetId = cLayer.id || (!isDefaultParent ? `contour-surface-${elem.toLowerCase()}-${cLayer.derivedFrom}` : `contour-surface-${elem.toLowerCase()}`);
        const existingDerived = getLayerById(targetId, win);
        // Same exact-id visibility rule as sounding; fallback only for config.
        const snapExact = win?.derivedContourSnapshots?.find((s) => s.id === targetId);
        const snap = snapExact || (!cLayer.derivedFrom ? win?.derivedContourSnapshots?.find((s) => s.model === "SURFACE" && s.element === elem) : null);
        const cfg = { ...(cLayer.render || cLayer.config || {}) };
        cfg.layerId = targetId;
        cfg.derivedFrom = cLayer.derivedFrom || stationLayerId;
        const isVisible = existingDerived ? (existingDerived.visible !== false) : (snapExact ? snapExact.visible !== false : cLayer.visible !== false);
        cfg.visible = isVisible;
        if (snap?.config) Object.assign(cfg, snap.config);
        if (existingDerived?.config) Object.assign(cfg, existingDerived.config);
        // Re-assert identity/visibility AFTER the merges: snapshots embed the
        // previous level's layerId/visible inside config (buildContourLayerMeta
        // bakes them into renderOptions), which would otherwise resurrect stale
        // ids and un-hide eye-hidden layers on level steps and fresh reloads.
        const cursorTime = win?.wallClockCursor ||
          (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
          (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
          getReferenceNowMs();
        const stationLayer = getLayerById(stationLayerId, win);
        const rawSamples = stationLayer?.sampleTimes || cLayer.sampleTimes || (!activeGroup?.isOverlay ? win?._obsTimeline?.files : undefined);
        const sampleTimes = Array.isArray(rawSamples) ? [...rawSamples].sort((a, b) => a.localeCompare(b)) : rawSamples;
        const cResolved = resolveLayerTime({
          ...cLayer,
          policy: cLayer.policy || stationLayer?.policy || (activeGroup?.isOverlay ? "hold" : undefined),
          sampleTimes,
        }, cursorTime);
        cLayer.resolved = cResolved;

        cfg.layerId = targetId;
        cfg.visible = isVisible;
        cfg.derivedFrom = cLayer.derivedFrom || stationLayerId;
        cfg.groupId = cLayer.groupId || cLayer._sourceGroupId || stationLayer?.groupId || stationLayer?._sourceGroupId || activeGroup?.focusedGroupId || activeGroup?.id;
        cfg.policy = cLayer.policy;
        cfg.tolerance = cLayer.tolerance;
        cfg.offset = cLayer.offset;
        cfg.sampleTimes = sampleTimes;
        cfg.resolved = cResolved;
        cfg.status = cResolved.status;
        cfg.isSoftStale = cResolved.status === "soft-stale";
        cfg.isHardStale = cResolved.isHardStale;
        cfg.obsTime = cResolved.sampleFile || win?.obsTime;
        cfg.file = cResolved.sampleFile || win?.obsTime;
        if (existingDerived?.colormap) cfg.colormap = existingDerived.colormap;
        else if (snap?.colormap) cfg.colormap = snap.colormap;
        if (cfg.lineColor == null && existingDerived?.color) cfg.lineColor = existingDerived.color;
        else if (snap?.color) cfg.lineColor = snap.color;
        if (!cfg.palettePath && typeof cfg.colormap === "string" && cfg.colormap.startsWith("palette:")) {
          cfg.colormap = elem;
        }

        if (cfg.palettePath) {
          const paletteKey = `palette:${targetId}`;
          try {
            const { loadXMLPalette } = await import("../utils/paletteLoader.js");
            const { setColormaps, COLORMAPS } = await import("../utils/colormaps.js");
            const stops = await loadXMLPalette(cfg.palettePath);
            if (stops) {
              setColormaps({ ...COLORMAPS, [paletteKey]: stops });
              cfg.colormap = paletteKey;
            }
            } catch {}
          }
        let targetStations = stations;
        if (cLayer.path && cLayer.path.includes("/api/derived/")) {
          try {
            const derivedStn = await fetchStationObservations(cLayer.path, cfg.file || win?.obsTime || "");
            if (derivedStn && Array.isArray(derivedStn.features) && derivedStn.features.length >= 3) {
              targetStations = derivedStn;
            }
          } catch (e) {
            console.warn(`[derivedContours] Failed to fetch derived surface stations for ${cLayer.path}:`, e);
          }
        }

        analyzeAndRenderSurfaceContours(map, targetStations, elem, cfg, win);
        const renderedLayer = getLayersForWindow(win).find((l) => l.id === targetId);
        if (renderedLayer && (renderedLayer.config?.showRaster || cLayer.render?.showRaster) && isVisible) {
          await triggerRasterOverlay(map, renderedLayer, win);
        }
        const hasShading = isVisible && (Boolean(renderedLayer?.config?.showFill ?? cfg.showFill) || Boolean(renderedLayer?.config?.showRaster ?? cLayer.render?.showRaster));
        if (hasShading) {
          const colormap = renderedLayer?.colormap || cfg.colormap || elem;
          updateLegend(elem, colormap, renderedLayer?.gridData?.stats?.min, renderedLayer?.gridData?.stats?.max, win, {
            layerId: targetId,
            id: targetId,
            name: cLayer.name,
            resolved: cResolved,
            status: cResolved.status,
            isSoftStale: cResolved.status === "soft-stale",
            isHardStale: cResolved.isHardStale,
          });
        } else {
          removeLegend(targetId || elem, win);
        }
      } catch (err) {
        console.warn(`[Main] Surface derived contour failed for ${cLayer.element}:`, err);
      }
    }
  } else {
    const winLayers = getLayersForWindow(win);
    let activeSurfaceContours = winLayers.filter((l) =>
      l.type === "contour" && l.model === "SURFACE" &&
      (l.derivedFrom === stationLayerId || (!l.derivedFrom && !winLayers.some((other) => other.type === "station" && other.id !== stationLayerId)))
    );
    if (activeSurfaceContours.length === 0 && Array.isArray(win?.derivedContourSnapshots)) {
      activeSurfaceContours = win.derivedContourSnapshots.filter((l) =>
        l.model === "SURFACE" &&
        (l.derivedFrom === stationLayerId || (!l.derivedFrom && !winLayers.some((other) => other.type === "station" && other.id !== stationLayerId)))
      );
    }
    if (activeSurfaceContours.length > 0) {
      for (const cLayer of activeSurfaceContours) {
        try {
          const elem = (cLayer.element || "SLP").toUpperCase();
          const isDefaultParent = !cLayer.derivedFrom || cLayer.derivedFrom === "surface-obs" || cLayer.derivedFrom === "station-surface" || cLayer.derivedFrom === "surface" || cLayer.derivedFrom === "default";
          const targetId = cLayer.id || (!isDefaultParent ? `contour-surface-${elem.toLowerCase()}-${cLayer.derivedFrom}` : `contour-surface-${elem.toLowerCase()}`);
          const existingDerived = getLayerById(targetId, win);
          // Same exact-id visibility rule as above; fallback only for config.
          const snapExact = win?.derivedContourSnapshots?.find((s) => s.id === targetId);
          const snap = snapExact || (!cLayer.derivedFrom ? win?.derivedContourSnapshots?.find((s) => s.model === "SURFACE" && s.element === elem) : null);
          const isVisible = existingDerived ? (existingDerived.visible !== false) : (snapExact ? snapExact.visible !== false : cLayer.visible !== false);
          const cfg = { ...(cLayer.config || {}), visible: isVisible, layerId: targetId, derivedFrom: cLayer.derivedFrom || stationLayerId };
          if (snap?.config) Object.assign(cfg, snap.config);
          if (existingDerived?.config) Object.assign(cfg, existingDerived.config);
          // Re-assert: win-layer/snapshot configs embed a stale layerId/visible
          // (baked into renderOptions at creation); keep this level's values.
          cfg.layerId = targetId;
          cfg.visible = isVisible;
          const stnLayerForFallback = getLayerById(stationLayerId, win);
          cfg.sampleTimes = stnLayerForFallback?.sampleTimes || cLayer.sampleTimes;
          cfg.obsTime = stnLayerForFallback?.file || win?.obsTime;
          cfg.file = stnLayerForFallback?.file || win?.obsTime;
          cfg.groupId = cLayer.groupId || cLayer._sourceGroupId || stnLayerForFallback?.groupId || activeGroup?.focusedGroupId || activeGroup?.id;
          if (existingDerived?.colormap) cfg.colormap = existingDerived.colormap;
          else if (snap?.colormap) cfg.colormap = snap.colormap;
          if (cfg.lineColor == null && existingDerived?.color) cfg.lineColor = existingDerived.color;
          else if (snap?.color) cfg.lineColor = snap.color;
          if (!cfg.palettePath && typeof cfg.colormap === "string" && cfg.colormap.startsWith("palette:")) {
            cfg.colormap = elem;
          }

          if (cfg.palettePath) {
            const paletteKey = `palette:${targetId}`;
            try {
              const { loadXMLPalette } = await import("../utils/paletteLoader.js");
              const { setColormaps, COLORMAPS } = await import("../utils/colormaps.js");
              const stops = await loadXMLPalette(cfg.palettePath);
              if (stops) {
                setColormaps({ ...COLORMAPS, [paletteKey]: stops });
                cfg.colormap = paletteKey;
              }
            } catch {}
          }
          let targetStations = stations;
          if (cLayer.path && cLayer.path.includes("/api/derived/")) {
            try {
              const derivedStn = await fetchStationObservations(cLayer.path, win?.obsTime || "");
              if (derivedStn && Array.isArray(derivedStn.features) && derivedStn.features.length >= 3) {
                targetStations = derivedStn;
              }
            } catch (e) {
              console.warn(`[derivedContours] Failed to fetch derived surface stations for ${cLayer.path}:`, e);
            }
          }

          analyzeAndRenderSurfaceContours(map, targetStations, elem, cfg, win);
          const renderedLayer = getLayersForWindow(win).find((l) => l.id === targetId);
          if (renderedLayer && (renderedLayer.config?.showRaster || cLayer.config?.showRaster) && isVisible) {
            await triggerRasterOverlay(map, renderedLayer, win);
          }
          const hasShading = isVisible && (Boolean(renderedLayer?.config?.showFill ?? cfg.showFill) || Boolean(renderedLayer?.config?.showRaster ?? cLayer.config?.showRaster));
          if (hasShading) {
            const colormap = renderedLayer?.colormap || cfg.colormap || elem;
            updateLegend(elem, colormap, renderedLayer?.gridData?.stats?.min, renderedLayer?.gridData?.stats?.max, win, {
              layerId: targetId,
              id: targetId,
              name: cLayer.name,
              resolved: renderedLayer?.resolved,
              status: renderedLayer?.status,
              isSoftStale: renderedLayer?.isSoftStale,
              isHardStale: renderedLayer?.isHardStale,
              isDesync: renderedLayer?.isDesync,
            });
          } else {
            removeLegend(targetId || elem, win);
          }
        } catch (err) {
          console.warn(`[Main] Surface active contour failed for ${cLayer.element}:`, err);
        }
      }
    } else {
      const stationLayer = getLayerById(stationLayerId, win);
      if (shouldAutoDeriveDefaultSLP(stationLayer)) {
        const stnGroupId = stationLayer?.groupId || stationLayer?._sourceGroupId || activeGroup?.focusedGroupId || activeGroup?.id;
        analyzeAndRenderSurfaceContours(map, stations, "SLP", {
          groupId: stnGroupId,
          derivedFrom: stationLayerId,
          sampleTimes: stationLayer?.sampleTimes,
          file: stationLayer?.file || win?.obsTime,
          obsTime: stationLayer?.obsTime || stationLayer?.file || win?.obsTime,
        }, win);
      }
    }
  }
  if (win?.derivedContourSnapshots) win.derivedContourSnapshots = null;
}

export async function loadUpperAirComposite(map, level = 500, obsTime = "20260828200000.000", win = getActiveWindow(), expectedSeq = null) {
  const curLevel = level || 500;
  // Guard upper-air sounding: validate that obsTime conforms to standard synoptic soundings (08:00 or 20:00 BJT)
  let effectiveObsTime = obsTime || "20260828200000.000";
  if (typeof effectiveObsTime === "string" && effectiveObsTime.length >= 10) {
    const hour = parseInt(effectiveObsTime.slice(8, 10), 10);
    if (hour !== 8 && hour !== 20) {
      console.warn(`[UpperAir] Warning: requested time ${effectiveObsTime} (hour ${hour}) is outside standard 08:00/20:00 synoptic soundings.`);
    }
  }
  const path = `UPPER_AIR/PLOT/${curLevel}`;
  let stations;
  try {
    stations = await fetchStationObservations(path, effectiveObsTime);
  } catch (err) {
    console.error("[Main] Upper-air composite load error:", err);
    showErrorToast(`Upper-air load failed (${curLevel}hPa): ${err.message || err}`);
    return;
  }
  if (win && expectedSeq !== null && expectedSeq !== undefined && win.loadSeq !== expectedSeq) {
    return; // Discard stale in-flight response from fast navigation
  }
  appState.set("stationData", stations);
  const activeGroup = win?.activeGroup;
  const groupStationLayer = activeGroup?.layers?.find((l) => l.type === "station");
  const layerId = groupStationLayer?.id || "station-upper";
  const existingStn = getLayerById(layerId, win);
  const snapStn = win?.layerSnapshots?.find((s) => s.id === layerId || (!s.id && s.type === "station" && s.model === "UPPER_AIR"));
  const isVisible = existingStn ? (existingStn.visible !== false) : (snapStn ? snapStn.visible !== false : (appState.state.layers.station !== false));
  const cursorTime = win?.wallClockCursor ||
    (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
    (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
    getReferenceNowMs();
  const stnResolved = resolveLayerTime(groupStationLayer || {
    id: layerId,
    type: "station",
    model: "UPPER_AIR",
    file: effectiveObsTime,
    policy: groupStationLayer?.policy,
    tolerance: groupStationLayer?.tolerance,
    offset: groupStationLayer?.offset,
    sampleTimes: groupStationLayer?.sampleTimes,
  }, cursorTime);
  const stnConfig = {
    model: groupStationLayer?.model || "UPPER_AIR",
    element: groupStationLayer?.element || "PLOT",
    level: curLevel,
    isUpperAir: true,
    ...(groupStationLayer?.render || {}),
    ...(groupStationLayer?.config || {}),
    ...(snapStn?.config || {}),
    ...(existingStn?.config || {}),
    resolved: stnResolved,
    status: stnResolved.status,
    isSoftStale: stnResolved.status === "soft-stale",
    isHardStale: stnResolved.isHardStale,
  };
  renderStationWeatherPlots(map, stations, isVisible, stnConfig, layerId);
  const stnLayer = addOrUpdateLayer({
    id: layerId,
    name: `${curLevel} hPa Sounding Station Plots`,
    type: "station",
    color: "#e3b341",
    visible: isVisible,
    removable: true,
    stationsGeoJSON: stations,
    model: "UPPER_AIR",
    element: "PLOT",
    level: curLevel,
    groupId: groupStationLayer?.groupId || groupStationLayer?._sourceGroupId || activeGroup?.focusedGroupId || activeGroup?.id || null,
    path,
    file: effectiveObsTime,
    obsTime: effectiveObsTime,
    policy: groupStationLayer?.policy,
    tolerance: groupStationLayer?.tolerance,
    offset: groupStationLayer?.offset,
    sampleTimes: groupStationLayer?.sampleTimes,
    resolved: stnResolved,
    status: stnResolved.status,
    isSoftStale: stnResolved.status === "soft-stale",
    isHardStale: stnResolved.isHardStale,
    config: stnConfig,
  }, win);
  if (win && getActiveWindow() === win) syncLayerControlForWindow(win);
  if (stnLayer?.config?.showStreamlines && isVisible) triggerStationStreamlines(map, stnLayer, win);
  if (stations?.features?.length >= 3) {
    await renderSoundingDerivedContoursForStation(map, stations, curLevel, activeGroup, win, layerId);
  }
  if (win) {
    const prefetchOpts = win.prefetchDirections ? { directions: win.prefetchDirections } : {};
    schedulePrefetch(win, 150, prefetchOpts);
  }
}

export async function loadObservationProduct(map, model, element, level, file, win = getActiveWindow(), customPath = null, expectedSeq = null, customStationLayerId = null) {
  let targetFile = file;
  if (typeof targetFile === "string") {
    targetFile = targetFile.trim();
    if (targetFile === "null" || targetFile === "undefined") {
      targetFile = "";
    } else if (targetFile.length === 14 && !targetFile.includes(".")) {
      targetFile = `${targetFile}.000`;
    }
  }
  const path = customPath || (model === "SURFACE" ? `SURFACE/${element}` : (model === "UPPER_AIR" ? `UPPER_AIR/${element}/${level || 500}` : `${model}/${element}`));
  const effectiveReqLevel = model === "SURFACE"
    ? null
    : (level !== undefined && level !== null ? level : (win?.activeGroup?.isOverlay ? null : win?.level));
  try {
    const stations = await fetchStationObservations(path, targetFile, effectiveReqLevel);
    if (win && expectedSeq !== null && expectedSeq !== undefined && win.loadSeq !== expectedSeq) {
      return; // Discard stale in-flight response from fast navigation
    }
    const activeGroup = win?.activeGroup;
    const groupStationLayer = customStationLayerId
      ? activeGroup?.layers?.find((l) => l.id === customStationLayerId)
      : activeGroup?.layers?.find((l) => l.type === "station");
    const isTLogP = element === "TLOGP" || (path && path.includes("TLOGP"));
    const layerId = customStationLayerId || groupStationLayer?.id || (isTLogP ? "upperair-tlogp-stations" : (model === "UPPER_AIR" ? "station-upper" : `station-${model.toLowerCase()}`));

    // Replacement data is in hand: only now retire the previous time-step's
    // wind/raster/barb visuals. Tearing them down before the guarded fetch
    // (as the step callers used to do) blanks the map while the store still
    // reports visible whenever the load discards or fails.
    // In overlay mode, only retire rasters derived from THIS station layer and
    // preserve unrelated overlaid rasters (e.g., satellite cloud imagery) and winds.
    if (activeGroup?.isOverlay) {
      const winLayers = getLayersForWindow(win);
      for (const l of winLayers) {
        if (l && l.derivedFrom === layerId && l.config?.showRaster) {
          try { removeRasterLayer(map, l.id); } catch {}
        }
      }
      const hasOtherWind = winLayers.some((l) => l && l.id !== layerId && (l.type === "wind" || l.config?.showWind || l.config?.showStreamlines));
      if (!hasOtherWind) {
        try { stopWindAnimation(map); } catch {}
        try { removeGridWindBarbs(map); } catch {}
      }
    } else {
      try { stopWindAnimation(map); } catch {}
      try { removeGridWindBarbs(map); } catch {}
      try { removeRasterLayer(map); } catch {}
    }
    appState.set("stationData", stations);
    if (isTLogP) {
      const winLayers = getLayersForWindow(win);
      const staleContours = winLayers.filter(
        (l) => l.type === "contour" && (l.model === "UPPER_AIR" || l.id?.startsWith("contour-sounding-"))
      );
      for (const sc of staleContours) {
        removeContourLayer(map, sc.id);
        removeLayer(sc.id, win);
      }
    }
    const existingStn = getLayerById(layerId, win);
    const snapStn = win?.layerSnapshots?.find((s) => s.id === layerId || (!s.id && s.type === "station" && s.model === model));
    const isVisible = existingStn
      ? (existingStn.visible !== false)
      : (snapStn ? snapStn.visible !== false : (groupStationLayer?.visible !== undefined ? groupStationLayer.visible !== false : (appState.state.layers.station !== false)));
    const name = groupStationLayer?.name || (isTLogP
      ? "Sounding Station Network"
      : (model === "UPPER_AIR" ? `${level || 500} hPa Sounding Station Plots` : `${model === "SURFACE" ? "Surface" : "Upper Air"} Station Observations`));
    const isRainProduct = /rain/i.test(element || "") || /rain/i.test(path || "");
    const cursorTime = win?.wallClockCursor ||
      (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
      (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
      getReferenceNowMs();
    const stnResolved = resolveLayerTime(groupStationLayer || {
      id: layerId,
      type: "station",
      model,
      element,
      file: targetFile,
      policy: groupStationLayer?.policy,
      tolerance: groupStationLayer?.tolerance,
      offset: groupStationLayer?.offset,
      sampleTimes: groupStationLayer?.sampleTimes,
    }, cursorTime);
    const stnConfig = {
      model: groupStationLayer?.model || model || "SURFACE",
      element: groupStationLayer?.element || element || "PLOT_GLOBAL_3H",
      isUpperAir: false,
      ...(isRainProduct ? { showRain6: true } : {}),
      ...(groupStationLayer?.render || {}),
      ...(groupStationLayer?.config || {}),
      ...(snapStn?.config || {}),
      ...(existingStn?.config || {}),
      resolved: stnResolved,
      status: stnResolved.status,
      isSoftStale: stnResolved.status === "soft-stale",
      isHardStale: stnResolved.isHardStale,
    };
    renderStationWeatherPlots(map, stations, isVisible, stnConfig, layerId);
    const stnLayer = addOrUpdateLayer({
      id: layerId,
      name,
      type: "station",
      color: "#e3b341",
      visible: isVisible,
      removable: true,
      stationsGeoJSON: stations,
      model,
      element,
      level,
      groupId: groupStationLayer?.groupId || groupStationLayer?._sourceGroupId || activeGroup?.focusedGroupId || activeGroup?.id || null,
      path,
      file: targetFile,
      obsTime: targetFile,
      policy: groupStationLayer?.policy,
      tolerance: groupStationLayer?.tolerance,
      offset: groupStationLayer?.offset,
      sampleTimes: groupStationLayer?.sampleTimes,
      resolved: stnResolved,
      status: stnResolved.status,
      isSoftStale: stnResolved.status === "soft-stale",
      isHardStale: stnResolved.isHardStale,
      config: stnConfig,
    }, win);
    if (win && getActiveWindow() === win) syncLayerControlForWindow(win);
    if (stnLayer?.config?.showStreamlines && isVisible) triggerStationStreamlines(map, stnLayer, win);
    if (model === "SURFACE" && stations?.features?.length >= 3) {
      await renderSurfaceDerivedContoursForStation(map, stations, activeGroup, win, layerId);
    }
    if (model === "UPPER_AIR" && !isTLogP && stations?.features?.length >= 3) {
      const curLevel = level || 500;
      await renderSoundingDerivedContoursForStation(map, stations, curLevel, activeGroup, win, layerId);
    }
    if (win) {
      const prefetchOpts = win.prefetchDirections ? { directions: win.prefetchDirections } : {};
      schedulePrefetch(win, 150, prefetchOpts);
    }
  } catch (err) {
    const existingOnErr = customStationLayerId
      ? getLayerById(customStationLayerId, win)
      : getLayersForWindow(win).find((l) => l && l.type === "station" && l.model === model);
    if (win?.activeGroup?.isOverlay && existingOnErr?.stationsGeoJSON?.features?.length > 0) {
      console.warn(`[Main] Keeping existing station data for overlaid layer ${existingOnErr.id} (${existingOnErr.file}); fetch failed for ${path}/${targetFile}:`, err?.message || err);
      return;
    }
    console.error("[Main] Observation load error:", err);
    showErrorToast(`Observation load failed: ${err.message || err}`);
  }
}
