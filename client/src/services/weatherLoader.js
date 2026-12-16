// weatherLoader.js - Loads and renders NWP forecast weather fields and derived wind kinematics
import * as tabWindowManager from "../ui/tabWindowManager.js";
import { getActiveWindow, updateWindowTitle } from "../ui/tabWindowManager.js";
import { getLayerById, addOrUpdateLayer, syncLayerControlForWindow } from "../ui/layerControl.js";
import * as contourLayerModule from "../layers/contourLayer.js";
import { renderContourLayers, setLayerIsobandVisibility, setLayerIsolineVisibility } from "../layers/contourLayer.js";
import { flushContourSource } from "../layers/contour/contourMapSync.js";
import { computeGridStats } from "../layers/contour/contourCompute.js";
import { resolveRenderLevels, clipLevelsToRange } from "../layers/contour/contourLevels.js";
import { renderBinaryRaster, renderGridRaster, removeRasterLayer } from "../layers/rasterLayer.js";
import { renderWindStreamlines, stopWindAnimation, renderGridWindBarbs, removeGridWindBarbs } from "../layers/windLayer.js";
import { fetchGridData, fetchGridBinaryStream, fetchTree } from "../api/catalogApi.js";
import { getObsTreeLimit, estimateCadenceMinutes, MAX_OVERLAY_HOLD_AGE_MINUTES } from "../ui/timeline/timelineMath.js";
import { updateLegend, removeLegend } from "../ui/legend.js";
import { appState } from "../store/appState.js";
import { resolveLatestForecastCycle, syncObservationTimeline } from "../utils/timelineSync.js";
import { schedulePrefetch } from "./prefetchService.js";
import { armContourReRender } from "./contourReRender.js";
import * as contourReRenderModule from "./contourReRender.js";
import { getCachedWindGrid, setCachedWindGrid } from "../utils/windGridCache.js";
import { showErrorToast } from "../ui/toast.js";
import { resolveLayerTime, parseTimestamp, parseOffset, getReferenceNowMs } from "../utils/timeResolver.js";
import { buildLayerLightingOptions } from "./lightingController.js";
import { getCompensatedGridView } from "../utils/solarLighting.js";

// Per-(window, layer) AbortControllers so rapid keyboard/timeline stepping
// cancels superseded in-flight grid fetches instead of saturating connections.
const inflightGridControllers = new Map();

function isAbortError(err) {
  return Boolean(err && (err.name === "AbortError" || err.code === 20));
}

/**
 * Decodes a 32-byte little-endian header + raw Float32Array payload returned
 * by `/api/data/grid/binary` into the standard `gridData` shape.
 */
export function decodeBinaryGridResponse(arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 32) {
    return null;
  }
  const view = new DataView(arrayBuffer);
  const start_lon = view.getFloat32(0, true);
  const end_lon = view.getFloat32(4, true);
  const start_lat = view.getFloat32(8, true);
  const end_lat = view.getFloat32(12, true);
  const n_lon = view.getInt32(16, true);
  const n_lat = view.getInt32(20, true);
  const min = view.getFloat32(24, true);
  const max = view.getFloat32(28, true);
  if (
    n_lon > 0 &&
    n_lat > 0 &&
    n_lon <= 5000 &&
    n_lat <= 5000 &&
    arrayBuffer.byteLength >= 32 + n_lon * n_lat * 4
  ) {
    const expectedValues = n_lon * n_lat;
    const values = new Float32Array(arrayBuffer, 32, expectedValues);
    const d_lon = n_lon > 1 ? (end_lon - start_lon) / (n_lon - 1) : 0;
    const d_lat = n_lat > 1 ? (end_lat - start_lat) / (n_lat - 1) : 0;
    return {
      header: {
        start_lon,
        end_lon,
        start_lat,
        end_lat,
        d_lon,
        d_lat,
        n_lon,
        n_lat,
      },
      values,
      stats: { min, max },
    };
  }
  // Graceful fallback when a proxy or test mock returns a JSON GridResponse on `/api/data/grid/binary`
  if (view.getUint8(0) === 0x7b /* '{' */ && typeof TextDecoder !== "undefined") {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(arrayBuffer));
      if (parsed && parsed.header && (parsed.values || (parsed.u && parsed.v))) {
        return parsed;
      }
    } catch {}
  }
  return null;
}

/**
 * Resolve a contour's stroke color across a timeline reload.
 *
 * `customOptions` comes from the active preset copy and is the authoritative
 * value for a time-step load. The live layer config is the fallback for
 * callers that load a field directly. `layer.color` is only a UI mirror and
 * must never outrank either config source.
 */
export function resolveLineColor({ customOptions = null, existingLayer = null, snapshot = null, defaultLineColor = "#ffffff" } = {}) {
  const values = [
    customOptions?.lineColor,
    existingLayer?.config?.lineColor,
    snapshot?.config?.lineColor,
    existingLayer?.color,
    snapshot?.color,
    defaultLineColor,
  ];
  return values.find((value) => typeof value === "string" && value.trim()) || defaultLineColor;
}

function getTabAutoAllocationForWindow(win) {
  if (!win) return null;
  if (win.autoAllocation) return win.autoAllocation;
  if (win.allocMode) return win.allocMode;
  const tabs = tabWindowManager.tabsState?.tabs;
  if (Array.isArray(tabs)) {
    for (const tab of tabs) {
      if (Array.isArray(tab?.windows) && tab.windows.some((w) => w === win || (win.id && w?.id === win.id))) {
        return tab.autoAllocation || null;
      }
    }
  }
  const activeTab = tabWindowManager.getActiveTab?.();
  if (activeTab && Array.isArray(activeTab.windows) && activeTab.windows.some((w) => w === win || (win.id && w?.id === win.id))) {
    return activeTab.autoAllocation || null;
  }
  return null;
}

function clearMissingFieldVisuals(map, win, existingLayer, meta) {
  const {
    layerId,
    name,
    model,
    element,
    level,
    path: dataPath,
    isWind,
    isVisible,
    cycle,
    effectivePeriod,
    groupId,
    sampleTimes,
    customOptions,
  } = meta;

  if (map) {
    try {
      flushContourSource(map, layerId);
      setLayerIsobandVisibility(map, layerId, false);
      setLayerIsolineVisibility(map, layerId, false);
      contourLayerModule.setLayerIsolineLabelVisibility?.(map, layerId, false);
      removeRasterLayer(map, layerId);
      if (isWind) {
        stopWindAnimation(map);
        removeGridWindBarbs(map);
      }
    } catch (e) {
      console.warn(`[weatherLoader] Failed to clear missing field visuals for ${layerId}:`, e);
    }
  }
  contourReRenderModule.disarmContourReRender?.(map, layerId, win);
  removeLegend(layerId || element, win);
  if (isWind && win) {
    win.windGridData = null;
  }

  const missingPayload = existingLayer
    ? {
        ...existingLayer,
        id: layerId,
        model: existingLayer.model || model,
        element: existingLayer.element || element,
        level: existingLayer.level ?? level,
        path: existingLayer.path || dataPath,
        gridData: null,
        file: null,
        period: effectivePeriod,
        stepLead: effectivePeriod,
        forecastCycle: cycle || existingLayer.forecastCycle,
        sampleTimes: (Array.isArray(sampleTimes) && sampleTimes.length > 0) ? sampleTimes : existingLayer.sampleTimes,
        status: "missing",
        isSoftStale: false,
        isHardStale: false,
        resolved: null,
      }
    : {
        id: layerId,
        name,
        type: isWind ? "wind" : "contour",
        element,
        level,
        model,
        path: dataPath,
        file: null,
        period: effectivePeriod,
        stepLead: effectivePeriod,
        forecastCycle: cycle,
        gridData: null,
        visible: isVisible,
        groupId: groupId || null,
        sampleTimes: Array.isArray(sampleTimes) && sampleTimes.length > 0 ? sampleTimes : undefined,
        status: "missing",
        isSoftStale: false,
        isHardStale: false,
        resolved: null,
        config: isWind
          ? {
              showWind: customOptions?.showWind ?? true,
              showBarbs: customOptions?.showBarbs ?? false,
              showRaster: customOptions?.showRaster ?? false,
            }
          : {
              showFill: customOptions?.showFill ?? true,
              showLine: customOptions?.showLine ?? true,
              showLabels: customOptions?.showLabels ?? true,
              showRaster: customOptions?.showRaster ?? false,
            },
      };

  addOrUpdateLayer(missingPayload, win);
  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
}

export async function loadWeatherField(map, model, element, level, period, customOptions = null, win = null, isTimeStep = false, expectedSeq = null) {
  if (!map || !model || !element || typeof model !== "string" || typeof element !== "string" || model.toLowerCase() === "null" || model.toLowerCase() === "undefined" || element.toLowerCase() === "null" || element.toLowerCase() === "undefined") {
    console.warn(`[weatherLoader] Aborting loadWeatherField: invalid map (${Boolean(map)}), model (${model}), or element (${element})`);
    return;
  }
  if (map && win) {
    try {
      map._micapsWindow = win;
      map._winId = win.id;
    } catch {}
  }
  const isVOR = element === "VOR";
  const isDIV = element === "DIV";
  const isDerivedWind = element === "WIND" && (customOptions?.type === "contour" || (customOptions?.id && customOptions.id.startsWith("contour-")) || customOptions?.derivedFrom);
  const isVortDiv = isVOR || isDIV || isDerivedWind;
  const isOverlayGroup = Boolean(win?.activeGroup?.isOverlay || customOptions?.isOverlay);
  const isOverlayAdd = Boolean(customOptions?.isOverlayAdd);
  const isLevelChange = Boolean(customOptions?.isLevelChange);
  const explicitObsFlag = customOptions?.isObservation;
  const isKnownObsModel = Boolean(
    model === "SWAN_PRODUCT" ||
    model === "SATELLITE" ||
    model === "CLDAS" ||
    (customOptions?.path && (customOptions.path.includes("SWAN") || customOptions.path.includes("SATELLITE") || customOptions.path.includes("FY4") || customOptions.path.includes("FY2") || customOptions.path.includes("CLDAS")))
  );
  const isObservationProduct = explicitObsFlag !== undefined
    ? Boolean(explicitObsFlag || isKnownObsModel)
    : Boolean(win?.isObservation || isKnownObsModel);

  let cycle = win?.forecastCycle;
  if (!cycle && !isObservationProduct) {
    cycle = await resolveLatestForecastCycle(model, isVortDiv ? "WIND" : element, level);
    if (win) {
      win.forecastCycle = cycle;
      updateWindowTitle(win);
    }
  }

  let cursorTime = win?.isObservation
    ? (win?.wallClockCursor ||
       (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
       (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
       getReferenceNowMs())
    : (win?.wallClockCursor ||
       (win?.forecastCycle ? parseTimestamp({ cycle: win.forecastCycle, period: period ?? win?.period ?? 0 }) : null) ||
       (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
       getReferenceNowMs());

  let targetLevel = level;
  const pathRangeMatch = (customOptions?.path || "").match(/\/(\d+[-_]\d+)(?:\/|$)/);
  if (targetLevel === null || targetLevel === undefined || targetLevel === "null" || targetLevel === "undefined" || String(targetLevel).trim() === "") {
    if (customOptions?.level !== undefined && customOptions?.level !== null) {
      targetLevel = customOptions.level;
    } else if (pathRangeMatch) {
      targetLevel = pathRangeMatch[1];
    } else if (win?.level !== undefined && win?.level !== null && !customOptions?.path?.includes("/api/derived/")) {
      targetLevel = win.level;
    } else if (win?.activeGroup?.defaultLevel !== undefined && win?.activeGroup?.defaultLevel !== null && !customOptions?.path?.includes("/api/derived/")) {
      targetLevel = win.activeGroup.defaultLevel;
    }
  }
  const hasLevel = targetLevel !== null && targetLevel !== undefined && targetLevel !== "null" && targetLevel !== "undefined" && String(targetLevel).trim().toLowerCase() !== "undefined" && String(targetLevel).trim().toLowerCase() !== "null" && targetLevel !== "" && targetLevel !== 0;
  const defaultPath = hasLevel ? `${model}/${element}/${targetLevel}` : `${model}/${element}`;
  let path = customOptions?.path || defaultPath;
  let dataPath = isVortDiv ? (hasLevel ? `${model}/WIND/${targetLevel}` : `${model}/WIND`) : path;
  const isWind = ((element === "WIND" || element.endsWith("/WIND") || element.endsWith("COTRECWIND")) && !isDerivedWind) || Boolean(customOptions?.isWind);
  const layerId = customOptions?.id || (isWind ? `wind-${element}` : (isVortDiv ? (hasLevel ? `contour-${model}-${element.toLowerCase()}-${targetLevel}` : `contour-${model}-${element.toLowerCase()}`) : `contour-${element}`));
  const defaultName = isWind
    ? (hasLevel ? `${targetLevel} hPa Wind Field (${model})` : `Wind Field (${model})`)
    : (isVortDiv
      ? `${hasLevel ? `${targetLevel} hPa ` : ""}Derived ${isVOR ? "Relative Vorticity" : (isDIV ? "Divergence" : "Wind Speed")} (${model})`
      : (hasLevel ? `${targetLevel} hPa ${element} (${model})` : `${element} (${model})`));
  const name = customOptions?.name || defaultName;

  const existingLayer = getLayerById(layerId, win);
  const snap = win?.layerSnapshots?.find((s) => s.id === layerId || (s.element === element && s.model === model));
  const isVisible = existingLayer
    ? (existingLayer.visible !== false)
    : (snap ? snap.visible !== false : (customOptions?.visible !== undefined ? customOptions.visible !== false : true));

  // Retrieve available real files for dataPath from catalog or customOptions
  let availableFiles = [];
  if (isVisible) {
    if (!customOptions?.isReload && Array.isArray(customOptions?.sampleTimes) && customOptions.sampleTimes.length > 0) {
      availableFiles = customOptions.sampleTimes;
    } else {
      try {
        const treeLimit = getObsTreeLimit(dataPath);
        const treeOpts = (!isObservationProduct && cycle) ? { cycle } : null;
        let fileEntries = treeOpts
          ? await fetchTree(dataPath, treeLimit, targetLevel, treeOpts)
          : await fetchTree(dataPath, treeLimit, targetLevel);
        // If fileEntries are subdirectories representing levels (e.g. 1000, 925, 850, 500, 2M_ABOVE_GROUND, 850-925), dive into the level
        const isLevelDirs =
          fileEntries.length > 0 &&
          fileEntries.every((e) => !e.name.includes(".") && (e.size === 0 || /^\d+$/.test(e.name) || /^[A-Z0-9_\-]+$/i.test(e.name)));
        if (isLevelDirs) {
          const chosenLvl = targetLevel || 500;
          if (!dataPath.endsWith(`/${chosenLvl}`)) {
            dataPath = `${dataPath}/${chosenLvl}`;
          }
          path = dataPath;
          targetLevel = chosenLvl;
          fileEntries = treeOpts
            ? await fetchTree(dataPath, treeLimit, targetLevel, treeOpts)
            : await fetchTree(dataPath, treeLimit, targetLevel);
        }
        if (Array.isArray(fileEntries)) {
          availableFiles = fileEntries
            .map((f) => f.name)
            .filter((n) => Boolean(n) && n.includes(".") && !/^\d+$/.test(n));
        }
      } catch (err) {
        console.warn(`[weatherLoader] fetchTree failed for ${dataPath}:`, err);
      }
    }
  }

  if (availableFiles.length > 0) {
    availableFiles.sort((a, b) => {
      const ta = parseTimestamp(a);
      const tb = parseTimestamp(b);
      if (ta !== null && tb !== null && ta !== tb) return ta - tb;
      return a.localeCompare(b);
    });
  }

  let shouldSyncObsTimeline = false;
  let overlayAdoptedFinerTimeline = false;
  if (isObservationProduct && dataPath) {
    const isFocusedOverlayLayer = !isOverlayGroup || customOptions?.isFocusedLayer !== false;
    if (isOverlayGroup && !isOverlayAdd && !isFocusedOverlayLayer) {
      // Non-focused overlaid layers must never steal win._obsTimeline or overwrite stepLength
      shouldSyncObsTimeline = false;
    } else if (!win?._obsTimeline || isLevelChange) {
      shouldSyncObsTimeline = true;
    } else if (isOverlayAdd) {
      if (win._obsTimelinePath === dataPath) {
        shouldSyncObsTimeline = true;
      } else {
        const existingCadence = estimateCadenceMinutes(win._obsTimeline.files, win._obsTimelinePath);
        const incomingCadence = estimateCadenceMinutes(availableFiles, dataPath);
        shouldSyncObsTimeline = incomingCadence < existingCadence;
        overlayAdoptedFinerTimeline = shouldSyncObsTimeline;
      }
    } else if (!isTimeStep) {
      shouldSyncObsTimeline = !isOverlayGroup || isFocusedOverlayLayer || win._obsTimelinePath === dataPath;
    }
  }

  if (shouldSyncObsTimeline) {
    try {
      // Only a FRESH observation load (no timeline / file yet) or explicit reload jumps
      // to the latest file; preserveStep keeps the user's selected step length on reload.
      // A vertical level/channel step (Up/Down) or overlay add arrives here with
      // isTimeStep=false too, keeping the user's step length and time position — EXCEPT
      // when an overlay adopts a finer-cadence timeline (e.g. Cloud over Upper-Air),
      // which resets the step length to the newly focused cadence's default.
      const freshObsLoad = !isTimeStep && !isOverlayAdd && !isLevelChange && (Boolean(customOptions?.isReload) || !win?._obsTimeline || !win?.obsTime);
      const syncTitle = isOverlayAdd ? (name || dataPath) : (win?.title || name);
      const syncFile = await syncObservationTimeline(dataPath, customOptions?.obsFile || win?.obsTime, syncTitle, win, {
        forceLatest: freshObsLoad,
        resetStep: overlayAdoptedFinerTimeline,
        preserveStep: Boolean(customOptions?.preserveStep),
        matchByTimestamp: isOverlayAdd || isLevelChange,
        level: targetLevel,
      });
      if (win && syncFile) {
        win.obsTime = syncFile;
        win.obsFile = syncFile;
        const syncedTs = parseTimestamp(syncFile);
        if (syncedTs) win.wallClockCursor = syncedTs;
      }
    } catch (e) {
      console.warn("[weatherLoader] syncObservationTimeline failed:", e);
    }
    if (win?.isObservation || isObservationProduct) {
      cursorTime = win?.wallClockCursor ||
        (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
        (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
        getReferenceNowMs();
    }
  }

  const cycleStr = cycle ? String(cycle) : "";
  const cycle8 = cycleStr.length === 10 ? cycleStr.slice(2) : cycleStr;
  const cycle10 = cycleStr.length === 8 ? `20${cycleStr}` : cycleStr;
  const cycleFiles = (cycleStr && availableFiles.length > 0)
    ? availableFiles.filter((f) => f.startsWith(`${cycleStr}.`) || f.startsWith(`${cycle8}.`) || f.startsWith(`${cycle10}.`))
    : [];
  // When cycle is present, candidateFiles must only contain files from that cycle
  let candidateFiles = cycleStr ? cycleFiles : availableFiles;
  const periodsList = (win?.discretePeriods || win?._forecastTimeline?.periods || [period]);
  const syntheticSampleTimes = cycleStr ? periodsList.map((p) => `${cycle}.${String(p).padStart(3, "0")}`) : [];
  const cycleTimeSet = new Set(candidateFiles);
  if (cycleStr) {
    for (const st of syntheticSampleTimes) {
      cycleTimeSet.add(st);
    }
  }
  let effectiveSampleTimes = cycleStr ? Array.from(cycleTimeSet).sort() : (candidateFiles.length > 0 ? [...candidateFiles] : []);

  let effectivePeriod = period;
  if (effectivePeriod === null || effectivePeriod === undefined || isNaN(Number(effectivePeriod)) || String(effectivePeriod) === "null") {
    if (customOptions?.period !== undefined && customOptions?.period !== null) {
      effectivePeriod = Number(customOptions.period);
    } else if (customOptions?.stepLead !== undefined && customOptions?.stepLead !== null) {
      effectivePeriod = Number(customOptions.stepLead);
    } else if (win?.period !== undefined && win?.period !== null && !isNaN(Number(win.period))) {
      effectivePeriod = Number(win.period);
    } else {
      effectivePeriod = 24;
    }
  } else {
    effectivePeriod = Number(effectivePeriod);
  }

  const isObsMode = explicitObsFlag === false
    ? isKnownObsModel
    : (isObservationProduct || Boolean(win?.isObservation || (!win?.forecastCycle && win?.obsTime)));
  const tabAllocMode = getTabAutoAllocationForWindow(win);
  const isStrictSplitPeriod = Boolean(
    !isObsMode && (
      customOptions?.strictPeriod ||
      tabAllocMode === "model" ||
      tabAllocMode === "step"
    )
  );
  const isLive = win?.timelineMode === "live";
  const policy = (customOptions?.policy || customOptions?.config?.policy || (isObsMode ? "hold" : "nearest")).toLowerCase();
  const hasPolicy = Boolean(customOptions?.policy || customOptions?.config?.policy);
  const rawOffset = customOptions?.offset ?? customOptions?.config?.offset;
  const hasOffset = rawOffset !== undefined && rawOffset !== null && rawOffset !== 0 && rawOffset !== "0";

  let file = null;
  let resolved = null;

  if (isObsMode && candidateFiles.length > 0) {
    const targetFile = customOptions?.obsFile || win?.obsTime || win?.obsFile;
    if (targetFile && candidateFiles.includes(targetFile)) {
      file = targetFile;
      const fileTs = parseTimestamp(file) || getReferenceNowMs();
      resolved = {
        status: "exact",
        isHardStale: false,
        sampleFile: file,
        targetTime: fileTs,
        sampleTime: fileTs,
      };
    } else if (isOverlayGroup || cursorTime) {
      const layerMetaForResolve = {
        id: layerId,
        model,
        element,
        level: targetLevel,
        policy: customOptions?.policy || customOptions?.config?.policy || "hold",
        tolerance: customOptions?.tolerance || customOptions?.config?.tolerance,
        offset: rawOffset,
        sampleTimes: candidateFiles,
      };
      resolved = resolveLayerTime(layerMetaForResolve, cursorTime, { forceLatestAt: isLive });
      file = resolved?.sampleFile || candidateFiles[candidateFiles.length - 1];
    } else {
      file = candidateFiles[candidateFiles.length - 1];
      const fileTs = parseTimestamp(file) || getReferenceNowMs();
      resolved = {
        status: "exact",
        isHardStale: false,
        sampleFile: file,
        targetTime: fileTs,
        sampleTime: fileTs,
      };
    }
    const isTimelineOwner = !isOverlayGroup || !win?._obsTimelinePath || win._obsTimelinePath === dataPath;
    if (win && file && isTimelineOwner) {
      win.obsTime = file;
      win.obsFile = file;
    }
  } else if (isObsMode && candidateFiles.length === 0 && isOverlayGroup && existingLayer?.file) {
    file = existingLayer.file;
  } else if (candidateFiles.length > 0 && (hasPolicy || hasOffset || isObsMode) && !(isStrictSplitPeriod && !hasOffset)) {
    const layerMetaForResolve = {
      id: layerId,
      model,
      element,
      level: targetLevel,
      cycle,
      forecastCycle: cycle,
      period: effectivePeriod,
      policy,
      tolerance: customOptions?.tolerance || customOptions?.config?.tolerance,
      offset: rawOffset,
      sampleTimes: candidateFiles,
    };
    resolved = resolveLayerTime(layerMetaForResolve, cursorTime, { forceLatestAt: isLive });
    if (resolved?.sampleFile) {
      file = resolved.sampleFile;
      const parts = file.split(".");
      if (parts.length > 1 && /^\d+$/.test(parts[1])) {
        effectivePeriod = parseInt(parts[1], 10);
      }
    }
  }

  if (!file) {
    if (hasOffset) {
      const offMin = parseOffset(rawOffset);
      effectivePeriod = Math.max(0, effectivePeriod + Math.round(offMin / 60));
    }
    file = `${cycle}.${String(effectivePeriod).padStart(3, "0")}`;

    if (isStrictSplitPeriod && !hasOffset) {
      const targetSuffix = `.${String(effectivePeriod).padStart(3, "0")}`;
      const exactCandidate = candidateFiles.find((cf) => cf === file || cf.endsWith(targetSuffix));
      if (exactCandidate) {
        file = exactCandidate;
      } else if (candidateFiles.length > 0) {
        // In split-model / split-step contrast, never keep stale data from a previous
        // lead time (e.g. 72h) when this model has no data at the requested period (e.g. 84h).
        if (win && expectedSeq !== null && expectedSeq !== undefined && win.loadSeq !== expectedSeq) {
          return;
        }
        clearMissingFieldVisuals(map, win, existingLayer, {
          layerId,
          name,
          model,
          element,
          level: targetLevel,
          path: dataPath,
          isWind,
          isVisible,
          cycle,
          effectivePeriod,
          groupId: customOptions?.groupId || customOptions?._sourceGroupId || existingLayer?.groupId || win?.activeGroup?.focusedGroupId || win?.activeGroup?.id || null,
          sampleTimes: effectiveSampleTimes.length > 0 ? effectiveSampleTimes : customOptions?.sampleTimes,
          customOptions,
        });
        return;
      }
    } else if (candidateFiles.length > 0 && !candidateFiles.includes(file)) {
      if (policy === "latest-at" || policy === "hold") {
        let bestFile = null;
        let bestLead = -1;
        for (const cf of candidateFiles) {
          const parts = cf.split(".");
          if (parts.length > 1 && /^\d+$/.test(parts[1])) {
            const p = parseInt(parts[1], 10);
            if (p <= effectivePeriod && p > bestLead) {
              bestLead = p;
              bestFile = cf;
            }
          }
        }
        file = bestFile || candidateFiles[candidateFiles.length - 1] || candidateFiles[0];
      } else {
        let closestFile = candidateFiles[0];
        let minDiff = Infinity;
        for (const cf of candidateFiles) {
          const parts = cf.split(".");
          if (parts.length > 1 && /^\d+$/.test(parts[1])) {
            const p = parseInt(parts[1], 10);
            const diff = Math.abs(p - effectivePeriod);
            if (diff < minDiff) {
              minDiff = diff;
              closestFile = cf;
            }
          }
        }
        if (minDiff <= 6 || hasPolicy) {
          file = closestFile;
        }
      }
      const parts = file.split(".");
      if (parts.length > 1 && /^\d+$/.test(parts[1])) {
        effectivePeriod = parseInt(parts[1], 10);
      }
    }
  }

  if (!resolved) {
    const layerMetaDummy = {
      id: layerId,
      model,
      element,
      level: targetLevel,
      cycle,
      forecastCycle: cycle,
      period: effectivePeriod,
      file,
      policy,
      tolerance: customOptions?.tolerance || customOptions?.config?.tolerance,
      offset: rawOffset,
      sampleTimes: effectiveSampleTimes.length > 0 ? effectiveSampleTimes : undefined,
    };
    resolved = resolveLayerTime(layerMetaDummy, cursorTime, { forceLatestAt: isLive });
  }

  // In overlay mode, never hold an ancient observation across a >24h data gap
  // (e.g. holding a 52-day-old October FY-4B scan with -1265h stale age). Clear
  // visuals cleanly and mark "missing" (No Data); scrubbing back into valid data
  // automatically restores the layer because sampleTimes and visibility are kept.
  if (
    isOverlayGroup &&
    isObservationProduct &&
    resolved &&
    !resolved.isDesync &&
    resolved.actualTimeMs != null &&
    Math.abs(resolved.ageMinutes) > MAX_OVERLAY_HOLD_AGE_MINUTES
  ) {
    if (win && expectedSeq !== null && expectedSeq !== undefined && win.loadSeq !== expectedSeq) {
      return;
    }
    clearMissingFieldVisuals(map, win, existingLayer, {
      layerId,
      name,
      model,
      element,
      level: targetLevel,
      path: dataPath,
      isWind,
      isVisible,
      cycle,
      effectivePeriod: null,
      groupId: customOptions?.groupId || customOptions?._sourceGroupId || existingLayer?.groupId || win?.activeGroup?.focusedGroupId || win?.activeGroup?.id || null,
      sampleTimes: effectiveSampleTimes.length > 0 ? effectiveSampleTimes : (existingLayer?.sampleTimes || customOptions?.sampleTimes),
      customOptions,
    });
    return;
  }

  const exCfg = existingLayer?.config || snap?.config || {};

  const isHeight = element === "HGT";
  const isTemp = element === "TMP" || element.includes("T-VAR") || element.includes("T_VAR");
  const isSLP = element.includes("SLP") || element.includes("PRMSL");
  const defaultLineColor = isHeight ? "#58a6ff" : (isTemp ? "#f85149" : (isVOR ? "#c678dd" : (isDIV ? "#56d4dd" : (isSLP ? "#58a6ff" : "#58a6ff"))));
  const lineColor = resolveLineColor({
    customOptions: isTimeStep ? customOptions : null,
    existingLayer,
    snapshot: snap,
    defaultLineColor: customOptions?.lineColor || defaultLineColor,
  });
  const opacity = exCfg.opacity ?? customOptions?.opacity ?? 0.75;
  let showFill = exCfg.showFill ?? customOptions?.showFill ?? (!isHeight && !isWind && !isVortDiv);
  const showLine = exCfg.showLine ?? customOptions?.showLine ?? !isWind;
  const showLabels = exCfg.showLabels ?? customOptions?.showLabels ?? true;
  const lineWidth = exCfg.lineWidth ?? customOptions?.lineWidth ?? (isVortDiv ? 2.0 : 1.4);
  const showWind = exCfg.showWind ?? customOptions?.showWind ?? isWind;
  const showBarbs = exCfg.showBarbs ?? customOptions?.showBarbs ?? false;
  let showRaster = exCfg.showRaster ?? customOptions?.showRaster ?? (isVortDiv ? false : Boolean(appState.state?.layers?.raster));
  if (showFill && showRaster) {
    showRaster = false;
  }
  const defaultBoldValues = isVOR ? [0, 10] : (isDIV ? [0] : customOptions?.boldValues);
  const boldValues = exCfg.boldValues ?? customOptions?.boldValues ?? defaultBoldValues;
  // null = explicit "built-in default" reset from the palette picker and must
  // win over the preset default; only fall through while the key is absent.
  const pickPalettePath = (...holders) => {
    for (const h of holders) {
      if (h && Object.prototype.hasOwnProperty.call(h, "palettePath")) return h.palettePath;
    }
    return undefined;
  };
  const pickedPalette = pickPalettePath(exCfg, customOptions, snap?.config);
  const savedPalettePath = pickedPalette === undefined ? null : pickedPalette;
  const smooth = exCfg.smooth ?? customOptions?.smooth ?? true;
  const smoothIterations = exCfg.smoothIterations ?? customOptions?.smoothIterations ?? 2;
  const labelSize = exCfg.labelSize ?? customOptions?.labelSize;
  const interval = exCfg.interval ?? customOptions?.interval ?? snap?.config?.interval ?? null;
  const levels = exCfg.levels ?? customOptions?.levels ?? snap?.config?.levels ?? null;

  if (!isVisible) {
    if (map) {
      flushContourSource(map, layerId);
      setLayerIsobandVisibility(map, layerId, false);
      setLayerIsolineVisibility(map, layerId, false);
      if (isWind) {
        stopWindAnimation(map);
        removeGridWindBarbs(map);
      }
    }
    contourReRenderModule.disarmContourReRender?.(map, layerId, win);
    removeLegend(layerId || element, win);

    addOrUpdateLayer({
      id: layerId,
      name,
      type: isWind ? "wind" : "contour",
      element,
      level: targetLevel,
      model,
      path: dataPath,
      file,
      period: effectivePeriod,
      stepLead: effectivePeriod,
      forecastCycle: cycle,
      gridData: null,
      colormap: customOptions?.colormap || element,
      color: lineColor,
      visible: false,
      groupId: customOptions?.groupId || customOptions?._sourceGroupId || existingLayer?.groupId || win?.activeGroup?.focusedGroupId || win?.activeGroup?.id || null,
      derivedFrom: customOptions?.derivedFrom || (isVortDiv ? (hasLevel ? `wind-${model}-${level}` : `wind-${model}`) : undefined),
      policy: customOptions?.policy,
      tolerance: customOptions?.tolerance,
      offset: customOptions?.offset,
      sampleTimes: effectiveSampleTimes.length > 0 ? effectiveSampleTimes : customOptions?.sampleTimes,
      resolved,
      status: resolved.status,
      isSoftStale: resolved.status === "soft-stale",
      isHardStale: resolved.isHardStale,
      config: isWind ? {
        showWind,
        showBarbs,
        showRaster,
        palettePath: savedPalettePath,
      } : {
        showFill,
        showLine,
        showLabels,
        lineColor,
        opacity,
        lineWidth,
        boldValues: exCfg.boldValues ?? customOptions?.boldValues,
        boldLineWidth: exCfg.boldLineWidth ?? customOptions?.boldLineWidth,
        labelSize,
        palettePath: savedPalettePath,
        showRaster,
        showWind: false,
        showBarbs: false,
        smooth,
        smoothIterations,
        interval,
        levels,
      },
    }, win);

    if (win && getActiveWindow() === win) {
      syncLayerControlForWindow(win);
    }
    return;
  }

  // In overlay mode, if stepping time resolves to the exact same file already
  // rendered on this layer (e.g. coarser cadence holding previous timestamp),
  // keep the existing visuals with no re-fetch, no flicker, and no errors.
  if (
    isTimeStep &&
    isOverlayGroup &&
    existingLayer &&
    existingLayer.file === file &&
    existingLayer.gridData &&
    existingLayer.visible === isVisible &&
    String(existingLayer.level ?? "") === String(targetLevel ?? "") &&
    existingLayer.path === dataPath
  ) {
    existingLayer.resolved = resolved;
    existingLayer.status = resolved.status;
    existingLayer.isSoftStale = resolved.status === "soft-stale";
    existingLayer.isHardStale = resolved.isHardStale;
    if (win && getActiveWindow() === win) {
      syncLayerControlForWindow(win);
    }
    return;
  }

  const abortKey = win?.id ? `${win.id}::${layerId}` : `global::${layerId}`;
  const prevController = inflightGridControllers.get(abortKey);
  if (prevController) {
    try {
      prevController.abort();
    } catch {}
  }
  const fetchController = typeof AbortController !== "undefined" ? new AbortController() : null;
  if (fetchController) {
    inflightGridControllers.set(abortKey, fetchController);
  }
  const fetchOpts = fetchController ? { signal: fetchController.signal } : {};

  try {
    let gridData;
    if (isVortDiv) {
      const cacheKey = hasLevel ? `${model}/WIND/${level}/${file}` : `${model}/WIND/${file}`;
      let windData = getCachedWindGrid(win, cacheKey);
      if (!windData) {
        if (!isStrictSplitPeriod && win?.windGridData && (win.level === level || !level) && win.windGridData.u && win.windGridData.v) {
          windData = win.windGridData;
        } else {
          windData = await fetchGridData(dataPath, file, null, fetchOpts);
          if (win) setCachedWindGrid(win, cacheKey, windData);
        }
      }
      if (win && !win.windGridData) {
        win.windGridData = windData;
      }
      const { buildKinematicGridData } = await import("../layers/kinematics.js");
      gridData = buildKinematicGridData(element, windData.u, windData.v, windData, {
        smoothOutput: smooth,
        outputSmoothIterations: smoothIterations,
      });
    } else {
      const preferBinaryRaster = !isWind && showRaster && !showFill && !showLine && isKnownObsModel;
      if (preferBinaryRaster) {
        try {
          const binBuffer = await fetchGridBinaryStream(path, file, targetLevel, fetchOpts);
          gridData = decodeBinaryGridResponse(binBuffer);
        } catch (binErr) {
          if (isAbortError(binErr) || fetchController?.signal?.aborted) {
            throw binErr;
          }
          gridData = null;
        }
      }
      if (!gridData) {
        gridData = await fetchGridData(path, file, targetLevel, fetchOpts);
      }
      if (isWind) {
        const cacheKey = hasLevel ? `${model}/WIND/${level}/${file}` : `${model}/WIND/${file}`;
        if (win) setCachedWindGrid(win, cacheKey, gridData);
      }
    }

    if (win && expectedSeq !== null && expectedSeq !== undefined && win.loadSeq !== expectedSeq) {
      return; // Discard stale in-flight response from fast navigation
    }
    if (file && effectiveSampleTimes && !effectiveSampleTimes.includes(file)) {
      effectiveSampleTimes.push(file);
      effectiveSampleTimes.sort((a, b) => a.localeCompare(b));
    }
    const updatedResolved = resolveLayerTime(
      {
        id: layerId,
        model,
        element,
        level: targetLevel,
        cycle,
        forecastCycle: cycle,
        period: effectivePeriod,
        file,
        policy,
        tolerance: customOptions?.tolerance || customOptions?.config?.tolerance,
        offset: rawOffset,
        sampleTimes: effectiveSampleTimes,
      },
      cursorTime,
      { forceLatestAt: isLive }
    );
    if (updatedResolved) {
      resolved = updatedResolved;
    }
    let colormap = customOptions?.colormap || element;
    if (model === "SATELLITE" || (path && path.includes("FY4B"))) {
      const chan = Number(targetLevel || (customOptions?.level) || (win?.level));
      if (chan >= 1 && chan <= 6) {
        colormap = "ALBEDO";
      } else if (chan >= 8 && chan <= 10) {
        colormap = "WV";
      } else if (chan === 7 || (chan >= 11 && chan <= 15)) {
        colormap = "IR_TEMP";
      }
    }

    if (!savedPalettePath && typeof colormap === "string" && colormap.startsWith("palette:")) {
      colormap = element;
    }

    // Restore a previously-chosen XML palette for this layer
    if (savedPalettePath) {
      const paletteKey = `palette:${layerId}`;
      const pathKey = `palette:${savedPalettePath}`;
      try {
        const { loadXMLPalette } = await import("../utils/paletteLoader.js");
        const { setColormaps, COLORMAPS } = await import("../utils/colormaps.js");
        // Look up by savedPalettePath first (never stale paletteKey from an earlier palette).
        let stops = COLORMAPS[pathKey] || COLORMAPS[savedPalettePath];
        if (!stops) {
          stops = await loadXMLPalette(savedPalettePath);
        }
        if (stops) {
          setColormaps({ ...COLORMAPS, [paletteKey]: stops, [pathKey]: stops, [savedPalettePath]: stops });
          if (existingLayer) existingLayer.colormap = paletteKey;
          colormap = paletteKey;
        }
      } catch { /* ignore — fall back to built-in */ }
    }

    if (!win?.activeGroup) {
      appState.set("gridData", gridData);
      if (win) {
        win.gridData = gridData;
        win.element = element;
        win.model = model;
        win.colormap = colormap;
      }
    }

    const lightingOpts = buildLayerLightingOptions(
      { model, element, level: targetLevel, path: dataPath, file, gridData },
      win,
      appState.get("lightingCompensation")
    );
    const effectiveGrid =
      appState.get("lightingCompensation") && lightingOpts && lightingOpts.mode !== "none"
        ? getCompensatedGridView(gridData, lightingOpts)
        : gridData;

    let effectiveInterval = interval;
    let effectiveLevels = levels;
    const candidateLevels = resolveRenderLevels({ interval, levels });
    if (candidateLevels && effectiveGrid) {
      const { zMin, zMax } = computeGridStats(effectiveGrid);
      if (Number.isFinite(zMin) && Number.isFinite(zMax) && zMax > zMin) {
        const inRange = clipLevelsToRange(candidateLevels, zMin, zMax);
        if (inRange.length === 0) {
          // Stale or wrong-level preset bounds (e.g. 500 hPa HGT 500..600 on 850/200 hPa,
          // or 850 hPa TMP -12..30 on 200 hPa) produce 0 isolines; fall back to auto levels.
          effectiveLevels = null;
          effectiveInterval = null;
        }
      }
    }

    if (!isWind && (showFill || showLine)) {
      renderContourLayers(map, effectiveGrid, element, {
        layerId,
        levels: effectiveLevels,
        showFill: isVisible && showFill,
        showRaster: false,
        showLine: isVisible && showLine,
        showLabels: isVisible && showLabels,
        lineColor,
        lineWidth,
        boldValues,
        boldLineWidth: exCfg.boldLineWidth ?? customOptions?.boldLineWidth,
        opacity,
        colormap,
        smooth,
        smoothIterations,
        labelSize,
        status: resolved.status,
        isSoftStale: resolved.status === "soft-stale",
        isHardStale: resolved.isHardStale,
        viewportBounds: (map && typeof map.getBounds === "function") ? map.getBounds().toArray() : null,
      });
    }

    addOrUpdateLayer({
      id: layerId,
      name,
      type: isWind ? "wind" : "contour",
      element,
      level: targetLevel,
      model,
      path: dataPath,
      file,
      period: effectivePeriod,
      stepLead: effectivePeriod,
      forecastCycle: cycle,
      gridData,
      colormap,
      color: lineColor,
      visible: isVisible,
      groupId: customOptions?.groupId || customOptions?._sourceGroupId || existingLayer?.groupId || win?.activeGroup?.focusedGroupId || win?.activeGroup?.id || null,
      derivedFrom: customOptions?.derivedFrom || (isVortDiv ? (hasLevel ? `wind-${model}-${level}` : `wind-${model}`) : undefined),
      policy: customOptions?.policy,
      tolerance: customOptions?.tolerance,
      offset: customOptions?.offset,
      sampleTimes: effectiveSampleTimes.length > 0 ? effectiveSampleTimes : customOptions?.sampleTimes,
      resolved,
      status: resolved.status,
      isSoftStale: resolved.status === "soft-stale",
      isHardStale: resolved.isHardStale,
      config: isWind ? {
        showWind,
        showBarbs,
        showRaster,
        palettePath: savedPalettePath,
        status: resolved.status,
        isSoftStale: resolved.status === "soft-stale",
        isHardStale: resolved.isHardStale,
      } : {
        showFill,
        showLine,
        showLabels,
        lineColor,
        opacity,
        lineWidth,
        boldValues: exCfg.boldValues ?? customOptions?.boldValues,
        boldLineWidth: exCfg.boldLineWidth ?? customOptions?.boldLineWidth,
        labelSize,
        palettePath: savedPalettePath,
        showRaster,
        showWind: false,
        showBarbs: false,
        smooth,
        smoothIterations,
        interval: effectiveInterval,
        levels: effectiveLevels,
        status: resolved.status,
        isSoftStale: resolved.status === "soft-stale",
        isHardStale: resolved.isHardStale,
      },
    }, win);

    if ((showFill || showLine) && !isWind) {
      const layerObj = getLayerById(layerId, win) || {
        id: layerId,
        name,
        element,
        level,
        model,
        path: dataPath,
        file,
        period: effectivePeriod,
        stepLead: effectivePeriod,
        forecastCycle: cycle,
        gridData,
        colormap,
        visible: isVisible,
        resolved,
        status: resolved.status,
        isSoftStale: resolved.status === "soft-stale",
        isHardStale: resolved.isHardStale,
        config: {
          showFill,
          showLine,
          showLabels,
          lineColor,
          opacity,
          lineWidth,
          boldValues: exCfg.boldValues ?? customOptions?.boldValues,
          boldLineWidth: exCfg.boldLineWidth ?? customOptions?.boldLineWidth,
          labelSize,
          palettePath: savedPalettePath,
          showRaster,
          smooth,
          smoothIterations,
          interval: effectiveInterval,
          levels: effectiveLevels,
          status: resolved.status,
          isSoftStale: resolved.status === "soft-stale",
          isHardStale: resolved.isHardStale,
        },
      };
      armContourReRender(map, { ...layerObj, gridData: effectiveGrid }, win);
    }

    // Bug fix: addOrUpdateLayer only re-renders the panel when winId === currentActiveWinId.
    // If the user switched tabs while data was loading, currentActiveWinId may differ even though
    // win is still the correct active window. Force a panel sync here to make layers visible immediately.
    if (win && getActiveWindow() === win) {
      syncLayerControlForWindow(win);
    }

    if (showRaster && isVisible) {
      const rasterOpts = {
        layerId,
        opacity,
        status: resolved.status,
        isSoftStale: resolved.status === "soft-stale",
        isHardStale: resolved.isHardStale,
        lighting: lightingOpts,
      };
      if (gridData && (gridData.values || (gridData.u && gridData.v))) {
        renderGridRaster(map, gridData, element, colormap, rasterOpts);
      } else {
        const binBuffer = await fetchGridBinaryStream(path, file, targetLevel, fetchOpts);
        renderBinaryRaster(map, binBuffer, element, colormap, rasterOpts);
      }
    }

    if (isWind && gridData.u && gridData.v) {
      if (isVisible && showWind) {
        renderWindStreamlines(map, gridData);
      } else {
        stopWindAnimation(map);
      }
      if (isVisible && showBarbs) {
        renderGridWindBarbs(map, gridData);
      } else {
        removeGridWindBarbs(map);
      }
    }

    const hasShading = isVisible && (Boolean(showFill) || Boolean(showRaster));
    if (hasShading) {
      updateLegend(element, colormap, effectiveGrid.stats?.min ?? gridData.stats?.min, effectiveGrid.stats?.max ?? gridData.stats?.max, win, {
        layerId,
        id: layerId,
        name,
        resolved,
        status: resolved.status,
        isSoftStale: resolved.status === "soft-stale",
        isHardStale: resolved.isHardStale,
        lightingCompensated: Boolean(
          appState.get("lightingCompensation") && lightingOpts && lightingOpts.mode !== "none"
        ),
      });
    } else {
      removeLegend(layerId || element, win);
    }

    if (win && !customOptions?.skipPrefetch) {
      const prefetchOpts = win.prefetchDirections ? { directions: win.prefetchDirections } : {};
      schedulePrefetch(win, 150, prefetchOpts);
    }
  } catch (err) {
    if (isAbortError(err) || fetchController?.signal?.aborted) {
      return;
    }
    if (win && expectedSeq !== null && expectedSeq !== undefined && win.loadSeq !== expectedSeq) {
      return;
    }
    if (isStrictSplitPeriod) {
      console.info(`[weatherLoader] No data for ${model} ${element} at +${effectivePeriod}h (${path}/${file}); clearing stale visuals.`);
      clearMissingFieldVisuals(map, win, existingLayer, {
        layerId,
        name,
        model,
        element,
        level: targetLevel,
        path: dataPath,
        isWind,
        isVisible,
        cycle,
        effectivePeriod,
        groupId: customOptions?.groupId || customOptions?._sourceGroupId || existingLayer?.groupId || win?.activeGroup?.focusedGroupId || win?.activeGroup?.id || null,
        sampleTimes: effectiveSampleTimes.length > 0 ? effectiveSampleTimes : customOptions?.sampleTimes,
        customOptions,
      });
      return;
    }
    if (isOverlayGroup && isTimeStep && existingLayer?.gridData) {
      console.warn(`[weatherLoader] Keeping previous data for overlaid layer ${layerId} (${existingLayer.file}); fetch failed for ${path}/${file}:`, err?.message || err);
      return;
    }
    console.error(`[Bootstrap] Field load failed for ${path}/${file}:`, err);
    showErrorToast(`Failed to load ${element}${hasLevel ? ` ${level}hPa` : ""}: ${err.message || err}`);
  } finally {
    if (fetchController && inflightGridControllers.get(abortKey) === fetchController) {
      inflightGridControllers.delete(abortKey);
    }
  }
}
