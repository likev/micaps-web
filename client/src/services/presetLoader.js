// presetLoader.js - Preset group loading, weather layer teardown, and config reload
import { getLayersForWindow, getLayerById, addOrUpdateLayer, clearWindowWeatherLayers, syncLayerControlForWindow } from "../ui/layerControl.js";
import { removeAllContourLayers } from "../layers/contourLayer.js";
import { stopWindAnimation, removeGridWindBarbs } from "../layers/windLayer.js";
import { removeStationLayer } from "../layers/stationLayer.js";
import { removeRasterLayer } from "../layers/rasterLayer.js";
import { loadTLogPLayer, removeTLogPLayer, tlogpController } from "../layers/tlogp/tlogpLayer.js";
import { loadTimeHeightLayer, removeTimeHeightLayer, timeHeightController } from "../layers/timeheight/timeHeightLayer.js";
import { loadLineHeightLayer, removeLineHeightLayer, lineHeightController, loadHovmollerLayer, removeHovmollerLayer, hovmollerController } from "../layers/lineprofile/lineProfileLayer.js";
import { loadEventLayer, removeEventLayer } from "../layers/eventLayer.js";
import { loadProfilerLayer, removeProfilerLayer } from "../layers/profilerLayer.js";
import { loadImageLayer, removeImageLayer } from "../layers/imageLayer.js";
import { clearLegends } from "../ui/legend.js";
import { getActiveWindow, updateWindowTitle, refreshPresetControls } from "../ui/tabWindowManager.js";
import { setNavBarPreset } from "../ui/navBar.js";
import { appState } from "../store/appState.js";
import { resolveForecastCycles, syncObservationTimeline, invalidateForecastCyclesCache } from "../utils/timelineSync.js";
import { setTimelineMode, setTimeSliderVisible } from "../ui/timeSlider.js";
import { resolveColormap } from "../utils/colormaps.js";
import { loadWeatherField } from "./weatherLoader.js";
import { loadObservationProduct } from "./derivedContours.js";
import { schedulePrefetch } from "./prefetchService.js";
import { loadPresetGroups, PRESET_GROUPS } from "../config/presets.js";
import { resolveLayerTime, parseTimestamp, getReferenceNowMs } from "../utils/timeResolver.js";
import { fetchTree, fetchStationObservations } from "../api/catalogApi.js";
import { clearDataCache } from "../api/apiClient.js";
import { isCustomPluginLayerType, removePluginLayer } from "../plugins/pluginLayerAdapter.js";
import { executePluginPreset } from "../plugins/pluginHost.js";
import { analyzeAndRenderSoundingElementContour } from "../layers/soundingAnalysis.js";
import { triggerRasterOverlay } from "../ui/layerActions.js";
import { updateLegend } from "../ui/legend.js";
import { filterObsFilesByStep, getObsTreeLimit, estimateCadenceMinutes, MAX_OVERLAY_HOLD_AGE_MINUTES } from "../ui/timeline/timelineMath.js";
import { getGlobalLocale, localizeEntityName } from "../lib/stores/i18nCore.js";
import { rewriteLayerModel } from "../lib/stores/tabsCore.js";

function canonicalCycleKey(cycle) {
  const digits = String(cycle || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(2, 10);
  if (digits.length >= 8) return digits.slice(0, 8);
  return digits;
}

function findMatchingCycle(cycles, targetCycle) {
  if (!Array.isArray(cycles) || cycles.length === 0 || !targetCycle) return null;
  if (cycles.includes(targetCycle)) return targetCycle;
  const targetKey = canonicalCycleKey(targetCycle);
  if (!targetKey) return null;
  return cycles.find((c) => canonicalCycleKey(c) === targetKey) || null;
}

export function clearAllWeatherLayersFromMap(map, win = null, { resetVisibility = false, skipSnapshot = false } = {}) {
  if (!map) return;
  if (skipSnapshot && win) {
    win.layerSnapshots = null;
    win.derivedContourSnapshots = null;
  }
  // Snapshot visibility/config before wiping so every clear path (preset reload,
  // init-cycle change, catalog load, level change) can restore operator state.
  // Only snapshot once per cycle — changeVerticalLevel pre-snapshots before
  // delegating here, so never overwrite a fresher snapshot with an emptied list.
  //
  // resetVisibility=true: fresh user-initiated group reload — preserve colors/configs
  // but reset all layers to visible so previously-hidden layers come back on reload.
  // resetVisibility=false (default): level change / init-cycle change — preserve
  // exact visible state so operator-hidden layers stay hidden across level steps.
  if (win && !skipSnapshot && !win.layerSnapshots) {
    try {
      const prev = getLayersForWindow(win);
      if (prev && prev.length > 0) {
        win.layerSnapshots = prev.map((l) => ({
          id: l.id,
          type: l.type,
          model: l.model,
          element: l.element,
          visible: resetVisibility ? true : (l.visible !== false),
          config: { ...(l.config || {}) },
          color: l.color,
          colormap: l.colormap,
          opacity: l.opacity,
        }));
        if (!resetVisibility && !win.derivedContourSnapshots) {
          const prevDerived = prev.filter(
            (l) => l && l.type === "contour" && (l.derivedFrom || l.model === "UPPER_AIR" || l.model === "SURFACE")
          );
          if (prevDerived.length > 0) {
            win.derivedContourSnapshots = prevDerived.map((l) => ({
              id: l.id,
              type: l.type,
              model: l.model,
              element: l.element,
              derivedFrom: l.derivedFrom,
              visible: l.visible !== false,
              config: { ...(l.config || {}) },
              color: l.color,
              colormap: l.colormap,
            }));
          }
        }
      }
    } catch { /* snapshot is best-effort */ }
  }
  try {
    removeAllContourLayers(map, win);
    stopWindAnimation(map);
    removeGridWindBarbs(map);
    removeStationLayer(map);
    removeRasterLayer(map);
    if (win) {
      const existingWinLayers = getLayersForWindow(win) || [];
      for (const l of existingWinLayers) {
        if (l && isCustomPluginLayerType(l.type)) {
          removePluginLayer(map, l, win);
        }
      }
    }
    // preservePreset: win.activeGroup IS the incoming `group` by reference in
    // loadPresetGroup — detaching profile layers here would wipe the pending
    // preset before iteration (tlogp/timeheight/lineheight/hovmoller would
    // never load). Controller teardown + layer-store removal still run.
    removeTLogPLayer(map, win, null, { preservePreset: true });
    removeTimeHeightLayer(map, win, null, { preservePreset: true });
    removeLineHeightLayer(map, win, null, { preservePreset: true });
    removeHovmollerLayer(map, win, null, { preservePreset: true });
    removeEventLayer(map, win);
    removeProfilerLayer(map, win);
    removeImageLayer(map, win);
    clearLegends(win);
  } catch (err) {
    console.warn("[Main] Error cleaning up weather layers:", err);
  }
  if (win) {
    win.windGridData = null;
    clearWindowWeatherLayers(win);
  }
}


function isLayerLevelCompatible(layer, level, group) {
  if (level === null || level === undefined) return false;
  if (!layer || layer.model === "SURFACE" || layer.level === 0 || layer._hasLevel === false) return false;
  const isSatChan = Boolean(
    (layer.model === "SATELLITE" || (layer.path && layer.path.includes("FY4"))) &&
    !/AMV/i.test(String(layer.element || layer.path || layer.id || ""))
  );
  const numLvl = Number(level);
  const groupHasChannelLevels = Array.isArray(group?.levels) && group.levels.length > 0 && group.levels.every((x) => Number(x) >= 1 && Number(x) <= 36);
  if (isSatChan) {
    return groupHasChannelLevels || (Number.isFinite(numLvl) && numLvl >= 1 && numLvl <= 36);
  }
  if (groupHasChannelLevels || (Number.isFinite(numLvl) && numLvl >= 1 && numLvl <= 36)) {
    return false;
  }
  return true;
}

function isLayerInFocusedGroup(layer, group, win) {
  const focusedId = group?.focusedGroupId || win?.focusedGroupId || null;
  if (!focusedId || !group?.isOverlay) return true;
  const layerGid = layer?.groupId || layer?._sourceGroupId || null;
  if (!layerGid) return true;
  return layerGid === focusedId;
}

function shouldAdoptObsTimeline(win, candidateFiles, obsPath, { freshObsLoad = false, isOverlayAdd = false, levelChanged = false, isLevelChange = false, isOverlayGroup = false, isFocusedLayer = true } = {}) {
  if (isOverlayGroup && !isOverlayAdd && !isFocusedLayer) {
    return false;
  }
  if (!win?._obsTimeline || freshObsLoad || isLevelChange) return true;
  if (isOverlayAdd) {
    if (win._obsTimelinePath === obsPath) return true;
    const existingCadence = estimateCadenceMinutes(win._obsTimeline.files, win._obsTimelinePath);
    const incomingCadence = estimateCadenceMinutes(candidateFiles, obsPath);
    return incomingCadence < existingCadence;
  }
  return Boolean(levelChanged || isFocusedLayer || win._obsTimelinePath === obsPath);
}

export async function loadPresetGroup(map, group, period = null, level = null, win = null, isTimeStep = false, expectedSeq = null, options = {}) {
  if (!group) {
    console.warn("[PresetGroup] Abort: no group");
    return;
  }
  if (!map) {
    console.warn(`[PresetGroup] Abort "${group.id || group.name}": no map instance`);
    return;
  }
  const isOverlayAdd = Boolean(options?.overlay);
  const isLevelChange = Boolean(options?.isLevelChange);
  const strictPeriod = Boolean(options?.strictPeriod);
  const preserveStep = Boolean(options?.preserveStep);
  const preserveVisibility = Boolean(options?.preserveVisibility);
  const preserveCycle = Boolean(options?.preserveCycle);
  const skipSnapshot = Boolean(options?.skipSnapshot);
  const isReload = Boolean(options?.isReload);
  const isOverlayGroup = Boolean(group.isOverlay || isOverlayAdd);
  if (!Array.isArray(group.layers) && group?.id) {
    try {
      const pristine = PRESET_GROUPS?.find((g) => g.id === group.id);
      if (pristine && Array.isArray(pristine.layers)) {
        group.layers = JSON.parse(JSON.stringify(pristine.layers));
      }
    } catch { /* fall through to the invalid-group guard */ }
  }
  if (!Array.isArray(group.layers)) {
    console.warn(`[PresetGroup] Abort "${group.id || group.name}": group.layers is not an array`);
    return;
  }
  if (!isTimeStep && !isOverlayGroup && group?.id) {
    // Self-heal: if a base preset layer was ✕-removed from this window copy,
    // restore it from the pristine global definition so fresh Load Data always
    // iterates the full preset (eye-hide is handled via resetVisibility below).
    // Respect model-swapped split-model windows so ECMWF_HR is never re-injected
    // on top of CMA_GFS / CMA_MESO / BEIJING_MR panes.
    try {
      const pristine = PRESET_GROUPS?.find((g) => g.id === group.id);
      if (pristine && Array.isArray(pristine.layers)) {
        const winModel = win?.model || null;
        for (const pl of pristine.layers) {
          if (pl?.derivedFrom) continue;
          const plIsObs = Boolean(
            pl?.isObservation ||
            pl?.model === "SURFACE" ||
            pl?.model === "UPPER_AIR" ||
            pl?.model === "SATELLITE" ||
            pl?.model === "SWAN_PRODUCT"
          );
          const exists = group.layers.some(
            (l) =>
              (pl.id && l.id === pl.id) ||
              (l.model === pl.model && l.element === pl.element) ||
              (
                !plIsObs &&
                winModel &&
                l.model === winModel &&
                l.element === pl.element &&
                l.type === pl.type &&
                (pl.level == null || l.level == null || String(l.level) === String(pl.level))
              )
          );
          if (!exists) {
            const restored = JSON.parse(JSON.stringify(pl));
            if (!plIsObs && winModel && restored.model && restored.model !== winModel) {
              rewriteLayerModel(restored, winModel);
            }
            group.layers.push(restored);
          }
        }
      }
    } catch { /* self-heal is best-effort */ }
  }
  if (map && win) {
    map._micapsWindow = win;
  }
  if (!isTimeStep && !isOverlayAdd) {
    if (skipSnapshot) {
      clearAllWeatherLayersFromMap(map, win, { resetVisibility: true, skipSnapshot: true });
    } else if (preserveVisibility) {
      // Silent auto-refresh: preserve operator visibility & layer customizations
      clearAllWeatherLayersFromMap(map, win, { resetVisibility: false });
    } else {
      // resetVisibility=true: fresh reload → previously-hidden layers come back visible
      clearAllWeatherLayersFromMap(map, win, { resetVisibility: true });
    }
  }

  const layersToLoad = (isOverlayAdd && Array.isArray(options?.overlayLayers) && options.overlayLayers.length > 0)
    ? options.overlayLayers
    : group.layers;

  const curPeriod = period !== null ? period : (win?.period ?? 24);
  const curLevel = group.hasLevel === false ? null : (level !== null ? level : (group.defaultLevel || win?.level || 500));
  const prevPeriod = win?.period;
  // Fresh observation loads must land on latest even when re-clicking the same
  // preset (applyPresetToWindow only clears on group-id change). Capture before
  // the first per-layer sync sets _obsTimeline, so every station layer in this
  // Load uses bypassCache + latest instead of the second layer downgrading via
  // stale cache. Level steps keep _obsTimeline and preserve the selected chip.
  const freshObsLoad = !isTimeStep && !isOverlayAdd && Boolean(group.isObservation) && (!win?._obsTimeline || !win?.obsTime);
  if (freshObsLoad) {
    clearDataCache();
  }

  // Rewrite derived/station ids to the requested level so Load Data at a
  // non-default level (e.g. 850 preset opened at 700) does not load stale
  // 500/850 ids/paths. Mirrors levelController rewriting for level steps.
  if (level !== null && group.hasLevel !== false && Array.isArray(layersToLoad)) {
    for (const l of layersToLoad) {
      if (isOverlayGroup && !isLayerLevelCompatible(l, level, group)) continue;
      if (l?.model === "UPPER_AIR") {
        l.level = level;
        if (l.type === "station") {
          l.id = `upperair-obs-${level}`;
          l.path = `UPPER_AIR/${l.element || "PLOT"}/${level}`;
          l.name = `${level} hPa Sounding Station Plots`;
        } else if (l.derivedFrom) {
          l.id = `contour-sounding-${(l.element || "HGT").toLowerCase()}-${level}`;
          if (typeof l.derivedFrom === "string" && l.derivedFrom.startsWith("upperair-obs-")) {
            l.derivedFrom = `upperair-obs-${level}`;
          }
          const elemName = l.element === "HGT" ? "Geopotential Height" : (l.element === "TMP" ? "Temperature" : (l.element === "DTD" ? "Dew-Point Depression" : (l.element === "VOR" ? "Relative Vorticity" : (l.element === "DIV" ? "Divergence" : l.element))));
          l.name = `${level} hPa Derived ${elemName}`;
        }
      } else if (l?.derivedFrom && (l.element === "VOR" || l.element === "DIV" || l.element === "WIND")) {
        l.level = level;
        l.id = `contour-${l.model || "ECMWF_HR"}-${String(l.element).toLowerCase()}-${level}`;
      } else if (l?.model === "SATELLITE" || (l?.path && l.path.includes("FY4B"))) {
        l.level = level;
        const chan = Number(level);
        let cm = "IR_TEMP";
        if (chan >= 1 && chan <= 6) {
          cm = "ALBEDO";
        } else if (chan >= 8 && chan <= 10) {
          cm = "WV";
        }
        if (!l.render) l.render = {};
        l.render.colormap = cm;
        l.colormap = cm;
      } else if (group.hasLevel) {
        l.level = level;
      }
    }
  }

  if (win) {
    win.activeGroup = group;
    if (group.hasLevel === false) {
      win.level = null;
    } else if (level !== null) {
      win.level = level;
    }
    win.period = curPeriod;
    if (group.hasLevel === false || group.id === "composite-tlogp" || group.layers?.some((l) => l.element === "TLOGP")) {
      if (win.layerSnapshots) {
        win.layerSnapshots = win.layerSnapshots.filter(
          (s) => s.type !== "contour" && !s.id?.startsWith("contour-sounding-") && s.id !== "upperair-obs-500"
        );
      }
      if (win.derivedContourSnapshots) {
        win.derivedContourSnapshots = null;
      }
    }
    const groupDisplayName = localizeEntityName(group, getGlobalLocale(), {
      model: win?.model,
      level: group.hasLevel !== false ? (level ?? win?.level ?? group.defaultLevel) : null,
    }) || group.name;
    const titleName = group.hasLevel && level !== null
      ? groupDisplayName
        // Drop any stale internal catalog-path suffix "(MODEL/ELEMENT/LEVEL)" from display names
        .replace(/\s*\((?:SURFACE|UPPER_AIR)\/[^)]*\)/i, "")
      : groupDisplayName;
    updateWindowTitle(win, win.activeGroup === group ? null : titleName);
  }
  if (win && getActiveWindow() === win) {
    appState.update({
      activeGroup: group,
      level: win.level,
      period: curPeriod,
      model: win.model,
      element: win.element,
      obsTime: win.obsTime,
      isObservation: win.isObservation,
    });
    setNavBarPreset(group.id);
  }

  const winTitle = `W${(win?.winIdx ?? 0) + 1}: ${group.name}`;
  if (!isTimeStep && !group.isObservation && win) {
    if (!isOverlayAdd && !group.isPlugin) {
      const pLayer = group.layers.find((l) => l.type === "contour" || l.type === "wind" || l.type === "timeheight" || l.type === "lineheight" || l.type === "hovmoller");
      // Fresh Loads bypass the 5-min cycle cache so a new model run appears
      // immediately; without this the loader could overwrite handleLoadData's
      // fresh latest with a stale cached cycles[0].
      const cycles = await resolveForecastCycles(pLayer?.model || win.model || "ECMWF_HR", pLayer?.element || win.element || "TMP", curLevel, true);
      const matchedCycle = findMatchingCycle(cycles, win.forecastCycle);
      if (matchedCycle) {
        win.forecastCycle = matchedCycle;
      } else if (!preserveCycle && (!win.forecastCycle || cycles.length > 0)) {
        win.forecastCycle = cycles[0];
      } else if (!win.forecastCycle && cycles.length > 0) {
        win.forecastCycle = cycles[0];
      }
      const effectiveCycles = (cycles && win.forecastCycle && !cycles.includes(win.forecastCycle))
        ? [win.forecastCycle, ...cycles]
        : cycles;
      updateWindowTitle(win);
      const isTimeHeight = group.id === "composite-ec-timeheight" || group.layers.some((l) => l.type === "timeheight");
      const isHovmoller = group.id === "composite-ec-hovmoller" || group.layers.some((l) => l.type === "hovmoller");
      const defaultStep = (isTimeHeight || isHovmoller) ? 12 : 6;
      const nwpPayload = { period: curPeriod, winTitle, initCycle: win.forecastCycle, cycles: effectiveCycles, stepLength: win.stepLength || defaultStep };
      win._nwpTimeline = nwpPayload;
      if (getActiveWindow() === win) {
        if (isTimeHeight || isHovmoller) {
          setTimeSliderVisible(false);
        } else {
          setTimelineMode("nwp", nwpPayload);
        }
      } else {
        win._pendingNwp = nwpPayload;
      }
    }
  }

  if (!group.isObservation && win?.forecastCycle) {
    const nwpValidTime = parseTimestamp({ cycle: win.forecastCycle, period: curPeriod ?? 0 });
    if (nwpValidTime) {
      win.wallClockCursor = nwpValidTime;
      if (typeof window !== "undefined") {
        window.__MICAPS_CURSOR__ = nwpValidTime;
      }
    }
  }

  console.log(`[PresetGroup] Loading "${group.name}" with levelOverride=${level}, period=+${curPeriod}h, cycle=${win?.forecastCycle}...`);

  const cursorTime = win?.wallClockCursor ||
    (!group.isObservation && win?.forecastCycle ? parseTimestamp({ cycle: win.forecastCycle, period: curPeriod ?? 0 }) : null) ||
    (group.isObservation && win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
    (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
    getReferenceNowMs();

  const processLayer = async (layer) => {
      const isFocusedLayer = isLayerInFocusedGroup(layer, group, win);
      let targetLevel = null;
      const isTLogPLayer = layer.element === "TLOGP" || (layer.path && layer.path.includes("TLOGP")) || layer.type === "tlogp";
      if (isTLogPLayer) {
        targetLevel = null;
      } else if (isOverlayGroup) {
        if (layer.model === "SURFACE" || layer.level === 0 || layer._hasLevel === false) {
          targetLevel = null;
        } else if (level !== null && isLayerLevelCompatible(layer, level, group)) {
          targetLevel = level;
        } else {
          targetLevel = layer.level ?? null;
        }
      } else if (group.hasLevel === false) {
        targetLevel = (layer.model === "SURFACE" || layer.level === 0) ? null : (layer.level || null);
      } else if (level !== null) {
        targetLevel = (layer.model === "SURFACE" || layer.level === 0) ? null : level;
      } else {
        targetLevel = layer.level || (group.hasLevel ? group.defaultLevel : null);
      }

      if (targetLevel && (layer.model === "SATELLITE" || (!isOverlayGroup && group.id?.toLowerCase().includes("fy4")) || layer.path?.includes("FY4"))) {
        if (win && typeof win.obsTime === "string" && /^C\d{3}_/i.test(win.obsTime)) {
          win.obsTime = `C${String(targetLevel).padStart(3, "0")}_${win.obsTime.replace(/^C\d{3}_/i, "")}`;
        }
        if (typeof layer.file === "string" && /^C\d{3}_/i.test(layer.file)) {
          layer.file = `C${String(targetLevel).padStart(3, "0")}_${layer.file.replace(/^C\d{3}_/i, "")}`;
        }
      }

      if (layer.type === "contour" || layer.type === "wind") {
        const isUpperAirContour = (layer.model === "UPPER_AIR" || (layer.path && layer.path.includes("/api/derived/UPPER_AIR")));
        const stnLayer = layersToLoad.find((l) => l.type === "station" && (l.model === "UPPER_AIR" || (l.path && l.path.includes("UPPER_AIR"))));
        const isSurfaceContour = (layer.model === "SURFACE" || (layer.path && layer.path.includes("/api/derived/SURFACE")));
        const surfaceStnLayer = layersToLoad.find((l) => l.type === "station" && (l.model === "SURFACE" || (l.path && l.path.includes("SURFACE"))));

        if (layer.derivedFrom && (layer.model === "SURFACE" || layer.model === "UPPER_AIR")) {
          // Skip loadWeatherField for station-derived contours;
          // station pass derives them once station data is fetched.
          return;
        }

        if (isUpperAirContour && stnLayer) {
          if (!layer.derivedFrom) {
            layer.derivedFrom = stnLayer.id || `upperair-obs-${stnLayer.level || targetLevel || 500}`;
          }
          return;
        }

        if (isSurfaceContour && surfaceStnLayer) {
          if (!layer.derivedFrom) {
            layer.derivedFrom = surfaceStnLayer.id || "surface-obs";
          }
          return;
        }

        if (isUpperAirContour && !stnLayer) {
          // Standalone upper-air derived contour layer (no station layer in preset group)
          const rawPath = String(layer.path || "").replace(/^\/?api\/derived\//, "").replace(/^derived\//, "");
          const obsPath = (rawPath && !rawPath.startsWith("http")) ? rawPath : `UPPER_AIR/${layer.element || "PLOT"}/${targetLevel || 500}`;
          let availableFiles = [];
          if (!freshObsLoad && Array.isArray(layer.sampleTimes) && layer.sampleTimes.length > 0) {
            availableFiles = [...layer.sampleTimes].sort((a, b) => a.localeCompare(b));
          } else if (!freshObsLoad && win?._obsTimelinePath === obsPath && Array.isArray(win?._obsTimeline?.files) && win._obsTimeline.files.length > 0) {
            availableFiles = [...win._obsTimeline.files].sort((a, b) => a.localeCompare(b));
          } else {
            try {
              const entries = await fetchTree(obsPath, getObsTreeLimit(obsPath));
              if (Array.isArray(entries) && entries.length > 0) {
                availableFiles = entries.map((e) => e.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
              }
            } catch (e) {
              console.warn(`[PresetGroup] fetchTree failed for ${obsPath}:`, e);
            }
          }

          if (availableFiles.length > 0) {
            layer.sampleTimes = availableFiles;
            layer.obsFiles = availableFiles;
          }

          let file = win?.obsTime;
          if (typeof file === "string" && file.length === 14 && !file.includes(".")) {
            file = `${file}.000`;
            if (win) win.obsTime = file;
          }
          const adoptUaTl = shouldAdoptObsTimeline(win, availableFiles, obsPath, { freshObsLoad, isOverlayAdd, isOverlayGroup, isFocusedLayer });
          if (adoptUaTl && (!file || freshObsLoad || !win?._obsTimeline || isOverlayAdd)) {
            file = await syncObservationTimeline(obsPath, freshObsLoad ? null : (win?.obsTime || file), winTitle, win, {
              forceLatest: freshObsLoad,
              preserveStep,
              matchByTimestamp: isOverlayAdd,
            });
            if (win) {
              win.obsTime = file;
              const syncedTs = parseTimestamp(file);
              if (syncedTs) win.wallClockCursor = syncedTs;
              if (getActiveWindow() === win) appState.set("obsTime", file);
              updateWindowTitle(win);
            }
          }

          const targetId = layer.id || `contour-sounding-${(layer.element || "").toLowerCase()}-${targetLevel || 500}`;
          const existingDerived = getLayerById(targetId, win);
          let targetFile = (isOverlayGroup && availableFiles.length === 0 && existingDerived?.file)
            ? existingDerived.file
            : (file || win?.obsTime);
          const isLive = group.mode === "live" || win?.timelineMode === "live";
          const effectiveCursorTime = win?.wallClockCursor ||
            (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
            cursorTime;
          const effectivePolicy = layer.policy || layer.config?.policy || (isOverlayGroup ? "hold" : undefined);

          if (availableFiles.length > 0) {
            const match = resolveLayerTime({ ...layer, policy: effectivePolicy, sampleTimes: availableFiles }, effectiveCursorTime, { forceLatestAt: isLive });
            if (match?.sampleFile) targetFile = match.sampleFile;
            else targetFile = availableFiles[availableFiles.length - 1];
            layer.resolved = match;
          }
          if (typeof targetFile === "string" && targetFile.length === 14 && !targetFile.includes(".")) {
            targetFile = `${targetFile}.000`;
          }
          layer.file = targetFile;
          if (!win?.obsTime && targetFile && win) {
            win.obsTime = targetFile;
          }

          if (isTimeStep && isOverlayGroup && existingDerived && existingDerived.file === targetFile && existingDerived.gridData) {
            existingDerived.resolved = layer.resolved;
            return;
          }

          const render = layer.render || {};
          const stations = await fetchStationObservations(obsPath, targetFile);

          const cfg = {
            ...render,
            id: targetId,
            layerId: targetId,
            groupId: layer.groupId || layer._sourceGroupId || group.id,
            name: layer.name,
            path: obsPath,
            visible: layer.visible !== false,
            colormap: resolveColormap(group, render, targetLevel) || (layer.colormap && !String(layer.colormap).startsWith("palette:") ? layer.colormap : null),
            file: targetFile,
            obsTime: targetFile,
          };

          analyzeAndRenderSoundingElementContour(map, stations, targetLevel || 500, layer.element, cfg, win);
          const renderedLayer = getLayersForWindow(win).find((l) => l.id === targetId);
          if (renderedLayer && (renderedLayer.config?.showRaster || render.showRaster) && cfg.visible) {
            await triggerRasterOverlay(map, renderedLayer, win);
          }
          const hasShading = cfg.visible && (Boolean(renderedLayer?.config?.showFill ?? cfg.showFill) || Boolean(renderedLayer?.config?.showRaster ?? render.showRaster));
          if (hasShading) {
            const colormap = renderedLayer?.colormap || cfg.colormap || layer.element;
            updateLegend(layer.element, colormap, renderedLayer?.gridData?.stats?.min, renderedLayer?.gridData?.stats?.max, win, {
              layerId: targetId,
              id: targetId,
              name: layer.name,
              resolved: layer.resolved,
            });
          }
          return;
        }

        if (isSurfaceContour && !surfaceStnLayer) {
          // Standalone surface derived contour layer (no station layer in preset group)
          const rawPath = String(layer.path || "").replace(/^\/?api\/derived\//, "").replace(/^derived\//, "");
          const obsPath = (rawPath && !rawPath.startsWith("http")) ? rawPath : "SURFACE/PLOT_GLOBAL_3H";
          let availableFiles = [];
          if (!freshObsLoad && Array.isArray(layer.sampleTimes) && layer.sampleTimes.length > 0) {
            availableFiles = [...layer.sampleTimes].sort((a, b) => a.localeCompare(b));
          } else if (!freshObsLoad && win?._obsTimelinePath === obsPath && Array.isArray(win?._obsTimeline?.files) && win._obsTimeline.files.length > 0) {
            availableFiles = [...win._obsTimeline.files].sort((a, b) => a.localeCompare(b));
          } else {
            try {
              const entries = await fetchTree(obsPath, getObsTreeLimit(obsPath));
              if (Array.isArray(entries) && entries.length > 0) {
                availableFiles = entries.map((e) => e.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
              }
            } catch (e) {
              console.warn(`[PresetGroup] fetchTree failed for ${obsPath}:`, e);
            }
          }

          if (availableFiles.length > 0) {
            layer.sampleTimes = availableFiles;
            layer.obsFiles = availableFiles;
          }

          let file = win?.obsTime;
          if (typeof file === "string" && file.length === 14 && !file.includes(".")) {
            file = `${file}.000`;
            if (win) win.obsTime = file;
          }
          const adoptSfcTl = shouldAdoptObsTimeline(win, availableFiles, obsPath, { freshObsLoad, isOverlayAdd, isOverlayGroup, isFocusedLayer });
          if (adoptSfcTl && (!file || freshObsLoad || !win?._obsTimeline || isOverlayAdd)) {
            file = await syncObservationTimeline(obsPath, freshObsLoad ? null : (win?.obsTime || file), winTitle, win, {
              forceLatest: freshObsLoad,
              preserveStep,
              matchByTimestamp: isOverlayAdd,
            });
            if (win) {
              win.obsTime = file;
              const syncedTs = parseTimestamp(file);
              if (syncedTs) win.wallClockCursor = syncedTs;
              if (getActiveWindow() === win) appState.set("obsTime", file);
              updateWindowTitle(win);
            }
          }

          const targetId = layer.id || `contour-surface-${(layer.element || "").toLowerCase()}`;
          const existingDerived = getLayerById(targetId, win);
          let targetFile = (isOverlayGroup && availableFiles.length === 0 && existingDerived?.file)
            ? existingDerived.file
            : (file || win?.obsTime);
          const isLive = group.mode === "live" || win?.timelineMode === "live";
          const effectiveCursorTime = win?.wallClockCursor ||
            (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
            cursorTime;
          const effectivePolicy = layer.policy || layer.config?.policy || (isOverlayGroup ? "hold" : undefined);

          if (availableFiles.length > 0) {
            const match = resolveLayerTime({ ...layer, policy: effectivePolicy, sampleTimes: availableFiles }, effectiveCursorTime, { forceLatestAt: isLive });
            if (match?.sampleFile) targetFile = match.sampleFile;
            else targetFile = availableFiles[availableFiles.length - 1];
            layer.resolved = match;
          }
          if (typeof targetFile === "string" && targetFile.length === 14 && !targetFile.includes(".")) {
            targetFile = `${targetFile}.000`;
          }
          layer.file = targetFile;
          if (!win?.obsTime && targetFile && win) {
            win.obsTime = targetFile;
          }

          if (isTimeStep && isOverlayGroup && existingDerived && existingDerived.file === targetFile && existingDerived.gridData) {
            existingDerived.resolved = layer.resolved;
            return;
          }

          const render = layer.render || {};
          const stations = await fetchStationObservations(obsPath, targetFile);

          const snapSfc = win?.layerSnapshots?.find((s) => s.id === targetId);
          const sfcVisible = existingDerived
            ? (existingDerived.visible !== false)
            : (snapSfc ? snapSfc.visible !== false : (layer.visible !== false));
          const cfg = {
            ...render,
            ...(snapSfc?.config || {}),
            id: targetId,
            layerId: targetId,
            groupId: layer.groupId || layer._sourceGroupId || group.id,
            name: layer.name,
            path: obsPath,
            visible: sfcVisible,
            colormap: snapSfc?.colormap || resolveColormap(group, render, null),
            file: targetFile,
            obsTime: targetFile,
          };

          const { analyzeAndRenderSurfaceContours } = await import("../layers/surfaceAnalysis.js");
          analyzeAndRenderSurfaceContours(map, stations, layer.element, cfg, win);
          const renderedLayer = getLayersForWindow(win).find((l) => l.id === targetId);
          if (renderedLayer && (renderedLayer.config?.showRaster || render.showRaster) && cfg.visible) {
            await triggerRasterOverlay(map, renderedLayer, win);
          }
          const hasShading = cfg.visible && (Boolean(renderedLayer?.config?.showFill ?? cfg.showFill) || Boolean(renderedLayer?.config?.showRaster ?? render.showRaster));
          if (hasShading) {
            const colormap = renderedLayer?.colormap || cfg.colormap || layer.element;
            updateLegend(layer.element, colormap, renderedLayer?.gridData?.stats?.min, renderedLayer?.gridData?.stats?.max, win, {
              layerId: targetId,
              id: targetId,
              name: layer.name,
              resolved: layer.resolved,
            });
          }
          return;
        }

        const layerResolved = resolveLayerTime(layer, cursorTime);
        layer.resolved = layerResolved;
        const render = layer.render || {};
        const layerPeriod = (layer.period !== undefined && layer.period !== null) ? layer.period : curPeriod;
        const isObs = layer.isObservation !== undefined
          ? Boolean(layer.isObservation)
          : Boolean(
              group.isObservation ||
              layer.model === "SWAN_PRODUCT" ||
              layer.model === "SATELLITE" ||
              (layer.path && (layer.path.includes("SWAN") || layer.path.includes("SATELLITE") || layer.path.includes("FY4") || layer.path.includes("FY2")))
            );
        await loadWeatherField(map, layer.model, layer.element, targetLevel, layerPeriod, {
          ...render,
          id: layer.id,
          groupId: layer.groupId || layer._sourceGroupId || group.id,
          name: layer.name,
          path: layer.path,
          period: layerPeriod,
          keepWind: true,
          isWind: layer.type === "wind",
          isObservation: isObs,
          isOverlay: isOverlayGroup,
          isOverlayAdd,
          isFocusedLayer,
          isReload,
          isLevelChange,
          strictPeriod,
          preserveStep,
          skipPrefetch: true,
          obsFile: win?.obsTime || win?.obsFile,
          visible: layer.visible !== false,
          colormap: resolveColormap(group, render, targetLevel) || (layer.colormap && !String(layer.colormap).startsWith("palette:") ? layer.colormap : null),
          policy: layer.policy || layer.config?.policy || render.policy || (isOverlayGroup && isObs ? "hold" : undefined),
          tolerance: layer.tolerance || layer.config?.tolerance || render.tolerance,
          offset: layer.offset || layer.config?.offset || render.offset,
          sampleTimes: layer.sampleTimes,
          resolved: layerResolved,
        }, win, isTimeStep, expectedSeq);
        const liveFieldLayer = getLayerById(layer.id, win);
        if (liveFieldLayer?.sampleTimes?.length && (isReload || !layer.sampleTimes || layer.sampleTimes.length === 0)) {
          layer.sampleTimes = liveFieldLayer.sampleTimes;
        }
        if (liveFieldLayer?.file) {
          layer.file = liveFieldLayer.file;
        }
      } else if (layer.type === "station") {
        const isTLogP = layer.element === "TLOGP" || (layer.path && layer.path.includes("TLOGP"));
        const obsPath = isTLogP
          ? (layer.path || "UPPER_AIR/TLOGP")
          : (layer.model === "UPPER_AIR" && targetLevel)
            ? `UPPER_AIR/${layer.element || "PLOT"}/${targetLevel}`
            : (layer.path || (layer.model === "UPPER_AIR"
              ? `UPPER_AIR/${layer.element || "PLOT"}/${targetLevel || 500}`
              : `${layer.model}/${layer.element}`));

        // 1. Collect real available files for this specific obsPath
        let availableFiles = [];
        if (!freshObsLoad && Array.isArray(layer.sampleTimes) && layer.sampleTimes.length > 0) {
          availableFiles = [...layer.sampleTimes].sort((a, b) => a.localeCompare(b));
        } else if (!freshObsLoad && win?._obsTimelinePath === obsPath && Array.isArray(win?._obsTimeline?.files) && win._obsTimeline.files.length > 0) {
          availableFiles = [...win._obsTimeline.files].sort((a, b) => a.localeCompare(b));
        } else {
          try {
            const entries = await fetchTree(obsPath, getObsTreeLimit(obsPath));
            if (Array.isArray(entries) && entries.length > 0) {
              availableFiles = entries.map((e) => e.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
            }
          } catch (e) {
            console.warn(`[PresetGroup] fetchTree failed for ${obsPath}:`, e);
          }
        }
        if (isTLogP && availableFiles.length > 0) {
          const filtered = filterObsFilesByStep(availableFiles, 12, true);
          if (filtered.length > 0) availableFiles = filtered;
        }
        if (availableFiles.length > 0) {
          layer.sampleTimes = availableFiles;
          layer.obsFiles = availableFiles;
        }

        // 2. Sync observation timeline if this is primary, path changed, or finer-cadence overlay
        const levelChanged = !isTimeStep && !isOverlayAdd && Boolean(group.isObservation) && level !== null && (!win?._obsTimeline || win?._obsTimelinePath !== obsPath);
        const isPrimaryObs = shouldAdoptObsTimeline(win, availableFiles, obsPath, { freshObsLoad, isOverlayAdd, levelChanged, isLevelChange, isOverlayGroup, isFocusedLayer });
        let file = win?.obsTime;
        if (typeof file === "string" && file.length === 14 && !file.includes(".")) {
          file = `${file}.000`;
          if (win) win.obsTime = file;
        }
        if (isPrimaryObs && (!file || freshObsLoad || !win?._obsTimeline || levelChanged || isOverlayAdd || isLevelChange)) {
          const overlayAdoptedFiner = Boolean(isOverlayAdd && win?._obsTimelinePath && win._obsTimelinePath !== obsPath);
          const syncTitle = isOverlayAdd ? (layer.name || obsPath) : winTitle;
          file = await syncObservationTimeline(obsPath, freshObsLoad ? null : (win?.obsTime || file), syncTitle, win, {
            forceLatest: freshObsLoad,
            resetStep: overlayAdoptedFiner,
            preserveStep,
            matchByTimestamp: isOverlayAdd || isLevelChange,
          });
          if (win) {
            win.obsTime = file;
            const syncedTs = parseTimestamp(file);
            if (syncedTs) win.wallClockCursor = syncedTs;
            if (getActiveWindow() === win) appState.set("obsTime", file);
            updateWindowTitle(win);
          }
        }

        const stationLayerId = (!isTLogP && layer.model === "UPPER_AIR" && targetLevel) ? `upperair-obs-${targetLevel}` : layer.id;
        const existingStnLayer = getLayerById(stationLayerId, win);

        // 3. Resolve targetFile using policy against available real files
        const isLive = group.mode === "live" || win?.timelineMode === "live";
        let targetFile = (isOverlayGroup && availableFiles.length === 0 && existingStnLayer?.file)
          ? existingStnLayer.file
          : (file || win?.obsTime);
        let layerResolved = null;
        const effectiveCursorTime = win?.wallClockCursor ||
          (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
          cursorTime;
        const effectivePolicy = layer.policy || layer.config?.policy || (isOverlayGroup ? "hold" : undefined);

        if (availableFiles.length > 0) {
          layerResolved = resolveLayerTime({
            ...layer,
            policy: effectivePolicy,
            sampleTimes: availableFiles,
          }, effectiveCursorTime, { forceLatestAt: isLive });
          if (layerResolved?.sampleFile) {
            targetFile = layerResolved.sampleFile;
          } else {
            targetFile = availableFiles[availableFiles.length - 1];
          }
        } else {
          layerResolved = resolveLayerTime({
            ...layer,
            policy: effectivePolicy,
            file: targetFile,
          }, effectiveCursorTime, { forceLatestAt: isLive });
        }

        if (typeof targetFile === "string") {
          targetFile = targetFile.trim();
          if (targetFile.length === 14 && !targetFile.includes(".")) {
            targetFile = `${targetFile}.000`;
          }
        }

        layer.resolved = layerResolved;
        layer.file = targetFile;
        if (!win?.obsTime && targetFile) {
          if (win) win.obsTime = targetFile;
        }

        // In overlay mode, if stepping time resolves to the exact same file already
        // rendered for this station layer (e.g. Surface holding 08:00 while Cloud steps
        // to 08:15), keep the rendered 08:00 data cleanly with no re-fetch or error.
        if (
          isTimeStep &&
          isOverlayGroup &&
          existingStnLayer &&
          existingStnLayer.file === targetFile &&
          existingStnLayer.stationsGeoJSON?.features?.length > 0
        ) {
          existingStnLayer.resolved = layerResolved;
          existingStnLayer.status = layerResolved?.status;
          existingStnLayer.isSoftStale = layerResolved?.status === "soft-stale";
          existingStnLayer.isHardStale = Boolean(layerResolved?.isHardStale);
          const winLayers = getLayersForWindow(win);
          for (const derived of winLayers) {
            if (derived && derived.derivedFrom === stationLayerId) {
              derived.resolved = layerResolved;
              derived.status = layerResolved?.status;
              derived.isSoftStale = layerResolved?.status === "soft-stale";
              derived.isHardStale = Boolean(layerResolved?.isHardStale);
            }
          }
          return;
        }

        console.log(`[PresetGroup] Station load ${obsPath}/${targetFile} (layer ${stationLayerId})`);
        await loadObservationProduct(map, layer.model, layer.element, targetLevel, targetFile, win, obsPath, expectedSeq, stationLayerId);
      } else if (layer.type === "tlogp") {
        const tlogpPath = layer.path || "UPPER_AIR/TLOGP";
        let availableFiles = [];
        if (!freshObsLoad && Array.isArray(layer.sampleTimes) && layer.sampleTimes.length > 0) {
          availableFiles = [...layer.sampleTimes].sort((a, b) => a.localeCompare(b));
        } else if (!freshObsLoad && win?._obsTimelinePath === tlogpPath && Array.isArray(win?._obsTimeline?.files) && win._obsTimeline.files.length > 0) {
          availableFiles = [...win._obsTimeline.files].sort((a, b) => a.localeCompare(b));
        } else {
          try {
            const entries = await fetchTree(tlogpPath, getObsTreeLimit(tlogpPath));
            if (Array.isArray(entries) && entries.length > 0) {
              availableFiles = entries.map((e) => e.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
            }
          } catch (e) {}
        }
        if (availableFiles.length > 0) {
          const filtered = filterObsFilesByStep(availableFiles, 12, true);
          if (filtered.length > 0) availableFiles = filtered;
          layer.sampleTimes = availableFiles;
          layer.obsFiles = availableFiles;
        }

        let file = win?.obsTime;
        if (typeof file === "string" && file.length === 14 && !file.includes(".")) {
          file = `${file}.000`;
          if (win) win.obsTime = file;
        }
        if (!file || freshObsLoad || !win?._obsTimeline || (!isTimeStep && group.isObservation && !win?.obsTime)) {
          file = await syncObservationTimeline(tlogpPath, freshObsLoad ? null : (win?.obsTime || file), winTitle, win, { forceLatest: freshObsLoad, preserveStep });
          if (win) {
            win.obsTime = file;
            updateWindowTitle(win);
          }
        }

        let targetFile = file || win?.obsTime;
        const isLive = group.mode === "live" || win?.timelineMode === "live";
        const effectiveCursorTime = win?.wallClockCursor ||
          (win?.obsTime ? parseTimestamp(win.obsTime) : null) ||
          cursorTime;

        if (availableFiles.length > 0) {
          const match = resolveLayerTime({ ...layer, sampleTimes: availableFiles }, effectiveCursorTime, { forceLatestAt: isLive });
          if (match?.sampleFile) targetFile = match.sampleFile;
          else targetFile = availableFiles[availableFiles.length - 1];
          layer.resolved = match;
        }
        if (typeof targetFile === "string" && targetFile.length === 14 && !targetFile.includes(".")) {
          targetFile = `${targetFile}.000`;
        }
        layer.file = targetFile;

        if (isTimeStep && tlogpController.isActive()) {
          await tlogpController.updateCycle(targetFile, win, map);
        } else {
          await loadTLogPLayer(map, layer, curPeriod, targetLevel, win);
        }
      } else if (layer.type === "timeheight") {
        if (isTimeStep && timeHeightController.isActive(win)) {
          timeHeightController.updateCursorLead(curPeriod, win);
        } else {
          await loadTimeHeightLayer(map, layer, win);
        }
      } else if (layer.type === "lineheight") {
        if (isTimeStep && lineHeightController.isActive(win)) {
          lineHeightController.setLead(curPeriod, win);
        } else {
          await loadLineHeightLayer(map, layer, win);
        }
      } else if (layer.type === "hovmoller") {
        if (isTimeStep && hovmollerController.isActive(win)) {
          // Panel owns its time: global steps are no-ops (swallowed)
        } else {
          await loadHovmollerLayer(map, layer, win);
        }
      } else if (layer.type === "event") {
        let availableFiles = Array.isArray(layer.sampleTimes) && layer.sampleTimes.length > 0 ? [...layer.sampleTimes] : [];
        if (layer.path && (availableFiles.length === 0 || freshObsLoad)) {
          try {
            const entries = await fetchTree(layer.path, getObsTreeLimit(layer.path));
            if (Array.isArray(entries) && entries.length > 0) {
              availableFiles = entries.map((e) => e.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
              layer.sampleTimes = availableFiles;
            }
          } catch {}
        }
        const adoptEventTl = layer.path && shouldAdoptObsTimeline(win, availableFiles, layer.path, { freshObsLoad, isOverlayAdd, isOverlayGroup, isFocusedLayer });
        if (adoptEventTl && (!win?._obsTimeline || freshObsLoad || isOverlayAdd)) {
          const file = await syncObservationTimeline(layer.path, freshObsLoad ? null : (win?.obsTime || layer.file), winTitle, win, {
            forceLatest: freshObsLoad,
            preserveStep,
            matchByTimestamp: isOverlayAdd,
          });
          if (win && file) {
            win.obsTime = file;
            const syncedTs = parseTimestamp(file);
            if (syncedTs) win.wallClockCursor = syncedTs;
            layer.file = file;
            if (win._obsTimeline?.files) {
              availableFiles = win._obsTimeline.files;
              layer.sampleTimes = availableFiles;
            }
          }
        }
        const existingEvt = getLayerById(layer.id || "event-layer", win);
        if (availableFiles.length > 0) {
          const effectiveCursorTime = win?.wallClockCursor || (win?.obsTime ? parseTimestamp(win.obsTime) : null) || cursorTime;
          const match = resolveLayerTime({
            ...layer,
            policy: layer.policy || layer.config?.policy || (isOverlayGroup ? "hold" : undefined),
            sampleTimes: availableFiles,
          }, effectiveCursorTime);
          layer.resolved = match;
          layer.file = match?.sampleFile || availableFiles[availableFiles.length - 1];
        } else if (isOverlayGroup && existingEvt?.file) {
          layer.file = existingEvt.file;
        } else if (win?.obsTime) {
          layer.file = win.obsTime;
        }
        if (isTimeStep && isOverlayGroup && existingEvt && existingEvt.file === layer.file) {
          existingEvt.resolved = layer.resolved;
          return;
        }
        await loadEventLayer(map, layer, win);
      } else if (layer.type === "profiler") {
        let availableFiles = Array.isArray(layer.sampleTimes) && layer.sampleTimes.length > 0 ? [...layer.sampleTimes] : [];
        if (layer.path && (availableFiles.length === 0 || freshObsLoad)) {
          try {
            const entries = await fetchTree(layer.path, getObsTreeLimit(layer.path));
            if (Array.isArray(entries) && entries.length > 0) {
              availableFiles = entries.map((e) => e.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
              layer.sampleTimes = availableFiles;
            }
          } catch {}
        }
        const adoptProfTl = layer.path && shouldAdoptObsTimeline(win, availableFiles, layer.path, { freshObsLoad, isOverlayAdd, isOverlayGroup, isFocusedLayer });
        if (adoptProfTl && (!win?._obsTimeline || freshObsLoad || isOverlayAdd)) {
          const file = await syncObservationTimeline(layer.path, freshObsLoad ? null : (win?.obsTime || layer.file), winTitle, win, {
            forceLatest: freshObsLoad,
            preserveStep,
            matchByTimestamp: isOverlayAdd,
          });
          if (win && file) {
            win.obsTime = file;
            const syncedTs = parseTimestamp(file);
            if (syncedTs) win.wallClockCursor = syncedTs;
            layer.file = file;
            if (win._obsTimeline?.files) {
              availableFiles = win._obsTimeline.files;
              layer.sampleTimes = availableFiles;
            }
          }
        }
        const existingProf = getLayerById(layer.id || "profiler-layer", win);
        if (availableFiles.length > 0) {
          const effectiveCursorTime = win?.wallClockCursor || (win?.obsTime ? parseTimestamp(win.obsTime) : null) || cursorTime;
          const match = resolveLayerTime({
            ...layer,
            policy: layer.policy || layer.config?.policy || (isOverlayGroup ? "hold" : undefined),
            sampleTimes: availableFiles,
          }, effectiveCursorTime);
          layer.resolved = match;
          layer.file = match?.sampleFile || availableFiles[availableFiles.length - 1];
        } else if (isOverlayGroup && existingProf?.file) {
          layer.file = existingProf.file;
        }
        if (isTimeStep && isOverlayGroup && existingProf && existingProf.file === layer.file) {
          existingProf.resolved = layer.resolved;
          return;
        }
        await loadProfilerLayer(map, layer, win);
      } else if (layer.type === "image") {
        let availableFiles = Array.isArray(layer.sampleTimes) && layer.sampleTimes.length > 0 ? [...layer.sampleTimes] : [];
        if (layer.path && (availableFiles.length === 0 || freshObsLoad)) {
          try {
            const entries = await fetchTree(layer.path, getObsTreeLimit(layer.path));
            if (Array.isArray(entries) && entries.length > 0) {
              availableFiles = entries.map((e) => e.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
              layer.sampleTimes = availableFiles;
            }
          } catch {}
        }
        const adoptImgTl = layer.path && shouldAdoptObsTimeline(win, availableFiles, layer.path, { freshObsLoad, isOverlayAdd, isOverlayGroup, isFocusedLayer });
        if (adoptImgTl && (!win?._obsTimeline || freshObsLoad || isOverlayAdd)) {
          const file = await syncObservationTimeline(layer.path, freshObsLoad ? null : (win?.obsTime || layer.file), winTitle, win, {
            forceLatest: freshObsLoad,
            preserveStep,
            matchByTimestamp: isOverlayAdd,
          });
          if (win && file) {
            win.obsTime = file;
            const syncedTs = parseTimestamp(file);
            if (syncedTs) win.wallClockCursor = syncedTs;
            layer.file = file;
            if (win._obsTimeline?.files) {
              availableFiles = win._obsTimeline.files;
              layer.sampleTimes = availableFiles;
            }
          }
        }
        const existingImg = getLayerById(layer.id || "image-dust", win);
        if (availableFiles.length > 0) {
          const effectiveCursorTime = win?.wallClockCursor || (win?.obsTime ? parseTimestamp(win.obsTime) : null) || cursorTime;
          const match = resolveLayerTime({
            ...layer,
            policy: layer.policy || layer.config?.policy || (isOverlayGroup ? "hold" : undefined),
            sampleTimes: availableFiles,
          }, effectiveCursorTime);
          layer.resolved = match;
          layer.file = match?.sampleFile || availableFiles[availableFiles.length - 1];
        } else if (isOverlayGroup && existingImg?.file) {
          layer.file = existingImg.file;
        } else if (win?.obsTime) {
          layer.file = win.obsTime;
        }
        if (
          isOverlayGroup &&
          layer.resolved &&
          !layer.resolved.isDesync &&
          layer.resolved.actualTimeMs != null &&
          Math.abs(layer.resolved.ageMinutes) > MAX_OVERLAY_HOLD_AGE_MINUTES
        ) {
          removeImageLayer(map, win);
          const imgId = layer.id || existingImg?.id || "image-dust";
          addOrUpdateLayer({
            ...(existingImg || {}),
            id: imgId,
            name: layer.name || existingImg?.name || "Satellite Image",
            type: "image",
            model: layer.model || existingImg?.model || "SATELLITE",
            element: layer.element || existingImg?.element || "DUST",
            path: layer.path || existingImg?.path,
            groupId: layer.groupId || layer._sourceGroupId || existingImg?.groupId || null,
            visible: existingImg ? (existingImg.visible !== false) : (layer.visible !== false),
            sampleTimes: availableFiles.length > 0 ? availableFiles : existingImg?.sampleTimes,
            file: null,
            status: "missing",
            isSoftStale: false,
            isHardStale: false,
            resolved: null,
          }, win);
          return;
        }
        if (isTimeStep && isOverlayGroup && existingImg && existingImg.file === layer.file) {
          existingImg.resolved = layer.resolved;
          return;
        }
        const snapImg = win?.layerSnapshots?.find((s) => s.id === (layer.id || "image-dust"));
        if (snapImg) {
          layer.visible = snapImg.visible !== false;
          if (typeof snapImg.opacity === "number") layer.opacity = snapImg.opacity;
          else if (typeof snapImg.config?.opacity === "number") layer.opacity = snapImg.config.opacity;
        }
        await loadImageLayer(map, layer, win);
      } else if (layer.type === "plugin") {
        await executePluginPreset(group.isPlugin ? group : layer.presetId, {
          winId: win?.id || null,
          period: curPeriod,
          level: targetLevel,
          obsTime: win?.obsTime || null,
          cycle: win?.forecastCycle || null,
          stepLength: win?.stepLength ?? null,
          isTimeStep,
          isReload,
          isAutoRefresh: Boolean(options?.isAutoRefresh),
          preserveVisibility,
          silent: Boolean(options?.silent),
        });
      }
  };

  let results = [];
  if (isOverlayGroup && !isOverlayAdd && !isTimeStep && (group.focusedGroupId || win?.focusedGroupId)) {
    // On overlay reload, run the focused dataset group's layers FIRST so the focused
    // group (e.g. Cloud/FY-4B) establishes win._obsTimeline, win.wallClockCursor, and
    // preserves its stepLength before background overlaid layers (e.g. Surface/Upper-Air)
    // resolve their held timestamps against that cursor.
    const focusedBatch = layersToLoad.filter((l) => isLayerInFocusedGroup(l, group, win));
    const otherBatch = layersToLoad.filter((l) => !isLayerInFocusedGroup(l, group, win));
    const focusedRes = focusedBatch.length > 0 ? await Promise.allSettled(focusedBatch.map(processLayer)) : [];
    const otherRes = otherBatch.length > 0 ? await Promise.allSettled(otherBatch.map(processLayer)) : [];
    results = [...focusedRes, ...otherRes];
  } else {
    results = await Promise.allSettled(layersToLoad.map(processLayer));
  }
  const anySuccess = results.some((r) => r.status === "fulfilled");
  for (const result of results) {
    if (result.status === "rejected") {
      console.warn(`[PresetGroup] Layer load failed for "${group.name}":`, result.reason);
    }
  }
  if (!anySuccess && win && prevPeriod !== undefined) {
    // Rollback period assignment if all layer loads failed
    win.period = prevPeriod;
  }
  // Snapshots are one-shot: consumed by the loaders above (existing+snap merge).
  // Clear here so a later unrelated preset cannot inherit stale visibility.
  if (win?.layerSnapshots) {
    win.layerSnapshots = null;
  }
  if (win?.derivedContourSnapshots) {
    win.derivedContourSnapshots = null;
  }
  if (win && getActiveWindow() === win) {
    syncLayerControlForWindow(win);
  }
  if (win) {
    const prefetchOpts = win.prefetchDirections ? { directions: win.prefetchDirections } : {};
    schedulePrefetch(win, 150, prefetchOpts);
  }
}

export async function reloadConfiguration() {
  invalidateForecastCyclesCache();
  await loadPresetGroups();
  refreshPresetControls();
  // NOTE: no legacy refreshNavBarPresets() here — it rewrites the Svelte-owned
  // #select-preset innerHTML behind the component. App.svelte refreshes its
  // presetGroups prop reactively after this call, which re-renders options.
  console.log("[Config] Preset configuration reloaded");
  const win = getActiveWindow();
  if (win?.map) {
    win.forecastCycle = null;
    if (win.activeGroup) {
      await loadPresetGroup(win.map, win.activeGroup, win.period, win.level, win);
    } else if (!win.isObservation && win.model && win.element) {
      await loadWeatherField(win.map, win.model, win.element, win.level, win.period, null, win);
    } else {
      clearAllWeatherLayersFromMap(win.map, win, { resetVisibility: true });
      clearLegends(win);
      updateWindowTitle(win);
    }
  }
}
