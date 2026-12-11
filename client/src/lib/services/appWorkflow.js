// appWorkflow.js - Pure application workflow orchestrator helpers for window presets, timeline visibility, and multi-window isolation
import { uiState } from "../stores/uiCore.js";
import { createTimelineState } from "../stores/timelineCore.js";
import { parseTimestamp, isBasemapLayer } from "../../utils/timeResolver.js";
import { getGlobalLocale } from "../stores/i18nCore.js";
import { parseTitleTemplates, resolveTitleTemplate } from "../../utils/titleTemplate.js";
import { isSatelliteGroup, selectObsChipsWindow, filterObsFilesByStep, shouldUseObsTimeSlider, estimateCadenceMinutes } from "../../ui/timeline/timelineMath.js";

/**
 * Determines whether a preset group requires hiding the forecast timeline
 * (e.g. specialized 2D profile panels like Time-Height or Hovmöller).
 */
export function shouldHideTimelineForGroup(group) {
  if (!group) return false;
  return Boolean(
    group.id === "composite-ec-timeheight" ||
    group.id === "composite-ec-hovmoller" ||
    group.layers?.some((l) => l.type === "timeheight" || l.type === "hovmoller")
  );
}

/**
 * Determines whether a preset group has its own specialized floating panel
 * (e.g. T-LogP, Time-Height, Line-Height, Time-Line / Hovmöller).
 * Auto-allocation must always be 'none' and disabled for these presets.
 */
export function isProfilePanelGroup(group) {
  if (!group) return false;
  if (
    group.id === "composite-ec-timeheight" ||
    group.id === "composite-ec-hovmoller" ||
    (typeof group.id === "string" && (
      group.id.includes("timeheight") ||
      group.id.includes("lineheight") ||
      group.id.includes("hovmoller") ||
      group.id.includes("tlogp")
    ))
  ) {
    return true;
  }
  if (Array.isArray(group.layers)) {
    return group.layers.some(
      (l) =>
        l?.type === "timeheight" ||
        l?.type === "hovmoller" ||
        l?.type === "lineheight" ||
        l?.type === "tlogp" ||
        l?.type === "timeline" ||
        l?.element === "TLOGP"
    );
  }
  return false;
}

export function isProfilePanelWindow(win) {
  if (!win) return false;
  if (isProfilePanelGroup(win.activeGroup)) return true;
  if (win.model === "UPPER_AIR" && (win.element === "TLOGP" || (typeof win.id === "string" && win.id.includes("tlogp")))) return true;
  if (Array.isArray(win.layers)) {
    return win.layers.some(
      (l) =>
        l?.type === "timeheight" ||
        l?.type === "hovmoller" ||
        l?.type === "lineheight" ||
        l?.type === "tlogp" ||
        l?.type === "timeline" ||
        l?.element === "TLOGP"
    );
  }
  return false;
}

export function isSurfaceGroup(group) {
  if (!group) return false;
  if (group.category === "Surface Observations" || group.id === "composite-surface") return true;
  if (group.model === "SURFACE" || group.model === "SURFACE_ANALYSIS") return true;
  if (Array.isArray(group.layers)) {
    return group.layers.some(
      (l) => l?.model === "SURFACE" || l?.model === "SURFACE_ANALYSIS" || (typeof l?.id === "string" && (l.id.startsWith("surface-obs") || l.id.startsWith("contour-surface-")))
    );
  }
  return false;
}

export function isUpperAirGroup(group) {
  if (!group) return false;
  if (group.category === "Upper-Air Observations" || (typeof group.id === "string" && group.id.startsWith("composite-upperair"))) return true;
  if (group.model === "UPPER_AIR") return true;
  if (Array.isArray(group.layers)) {
    return group.layers.some(
      (l) => l?.model === "UPPER_AIR" || (typeof l?.id === "string" && (l.id.startsWith("upperair-") || l.id.startsWith("contour-sounding-")))
    );
  }
  return false;
}

export function isSatelliteWindow(win) {
  if (!win) return false;
  if (win.model === "SATELLITE") return true;
  if (isSatelliteGroup(win.activeGroup)) return true;
  if (Array.isArray(win.layers)) {
    return win.layers.some(
      (l) => l?.model === "SATELLITE" || l?.type === "image" || /SATELLITE|FY4|FY-4|FY2|FY-2/i.test(String(l?.path || l?.element || l?.id || ""))
    );
  }
  if (typeof win.title === "string" && /卫星|Satellite|FY-?4|FY-?2/i.test(win.title)) return true;
  return false;
}

export function isRadarWindow(win) {
  if (!win) return false;
  if (win.model === "RADAR" || win.model === "SWAN_PRODUCT") return true;
  if (/RADAR|SWAN/i.test(String(win.activeGroup?.id || win.activeGroup?.model || win.activeGroup?.category || ""))) return true;
  if (Array.isArray(win.layers)) {
    return win.layers.some(
      (l) => l?.model === "RADAR" || l?.model === "SWAN_PRODUCT" || /RADAR|SWAN/i.test(String(l?.path || l?.element || l?.id || ""))
    );
  }
  if (typeof win.title === "string" && /雷达|Radar|SWAN/i.test(win.title)) return true;
  return false;
}

export function isSurfaceWindow(win) {
  if (!win) return false;
  if (isSatelliteWindow(win) || isRadarWindow(win)) return false;
  if (isSurfaceGroup(win.activeGroup)) return true;
  if (win.model === "SURFACE" || win.model === "SURFACE_ANALYSIS") return true;
  if (win.isObservation && (win.activeGroup?.hasLevel === false || win.hasLevel === false)) return true;
  if (Array.isArray(win.layers)) {
    return win.layers.some(
      (l) => l?.model === "SURFACE" || l?.model === "SURFACE_ANALYSIS" || (typeof l?.id === "string" && (l.id.startsWith("surface-obs") || l.id.startsWith("contour-surface-")))
    );
  }
  if (typeof win.title === "string" && (win.title.includes("地面") || win.title.includes("Surface"))) return true;
  return false;
}

export function isUpperAirWindow(win) {
  if (!win) return false;
  if (isSatelliteWindow(win) || isRadarWindow(win)) return false;
  if (isUpperAirGroup(win.activeGroup)) return true;
  if (win.model === "UPPER_AIR") return true;
  if (win.isObservation && (win.activeGroup?.hasLevel === true || win.hasLevel === true || (win.level !== null && win.level !== undefined && win.level > 0))) return true;
  if (Array.isArray(win.layers)) {
    return win.layers.some(
      (l) => l?.model === "UPPER_AIR" || (typeof l?.id === "string" && (l.id.startsWith("upperair-") || l.id.startsWith("contour-sounding-")))
    );
  }
  if (typeof win.title === "string" && (win.title.includes("高空") || win.title.includes("Upper"))) return true;
  return false;
}

/**
 * Applies a preset group's metadata, levels, and timeline mode to a window object.
 * Synchronizes uiState.timelineVisible according to Section 1.5 specifications.
 */
export function applyPresetToWindow(win, group, overrideLevel = null, timelinesMap = null) {
  if (!win || !group) return null;
  const isSpecialProfile = shouldHideTimelineForGroup(group);
  const previousGroupId = win.activeGroup?.id;

  // Use JSON round-trip to safely copy plain data from the group,
  // since `group` may be a Svelte 5 reactive $state proxy (or contain
  // non-serializable references like MapLibre map instances or DOM nodes)
  // that would cause structuredClone to throw a DataCloneError.
  const groupCopy = JSON.parse(JSON.stringify(group));
  if (Array.isArray(groupCopy.layers)) {
    for (const l of groupCopy.layers) {
      delete l.sampleTimes;
      delete l.obsFiles;
      if (!l.groupId && groupCopy.id) l.groupId = groupCopy.id;
      if (!l._sourceGroupId && groupCopy.id) l._sourceGroupId = groupCopy.id;
    }
  }
  const initialDesc = createDatasetGroupDescriptor(groupCopy, overrideLevel);
  groupCopy.datasetGroups = [initialDesc];
  groupCopy.focusedGroupId = initialDesc.id;
  win.activeGroup = groupCopy;
  win.focusedGroupId = initialDesc.id;
  win.isObservation = Boolean(groupCopy.isObservation);
  win.forecastCycle = null;
  if (groupCopy.isObservation) {
    win.obsTime = null;
    win._obsTimeline = null;
    win._obsTimelinePath = null;
    const isUpper = /upper|tlogp/i.test(groupCopy.id || "") ||
      (Array.isArray(groupCopy.layers) && groupCopy.layers.some((l) =>
        l?.model === "UPPER_AIR" || String(l?.path || "").includes("TLOGP") || l?.element === "TLOGP"));
    if (previousGroupId !== groupCopy.id || !win.stepLength) {
      win.stepLength = isUpper ? 12 : 3;
    }
  } else if (previousGroupId !== groupCopy.id || !win.stepLength) {
    // Observation files belong to a product path/level. Never carry a file
    // from the previous preset into a newly selected surface/upper-air plot.
    win.obsTime = null;
    win._obsTimeline = null;
    win._obsTimelinePath = null;
    win.stepLength = isSpecialProfile ? 12 : 6;
  }
  if (!groupCopy.isObservation) {
    win.model = null;
    win.element = null;
    win.obsTime = null;
    win.wallClockCursor = null;
    if (groupCopy.forecastCycle) {
      const nwpValid = parseTimestamp({ cycle: groupCopy.forecastCycle, period: groupCopy.period ?? win.period ?? 0 });
      if (nwpValid) {
        win.wallClockCursor = nwpValid;
        if (typeof window !== "undefined") {
          window.__MICAPS_CURSOR__ = nwpValid;
        }
      }
    } else if (typeof window !== "undefined") {
      window.__MICAPS_CURSOR__ = null;
    }
  } else {
    win.wallClockCursor = null;
    if (typeof window !== "undefined") {
      window.__MICAPS_CURSOR__ = null;
    }
  }
  if (groupCopy.hasLevel === false) {
    win.level = null;
  } else if (overrideLevel !== null) {
    win.level = overrideLevel;
  } else if (groupCopy.defaultLevel !== undefined && groupCopy.defaultLevel !== null) {
    win.level = groupCopy.defaultLevel;
  }
  const rawLocName = (getGlobalLocale() === "zh" && groupCopy.name_zh)
    ? groupCopy.name_zh
    : (groupCopy.name || groupCopy.name_en || groupCopy.id);
  const locName = resolveTitleTemplate(rawLocName, { model: win.model, level: win.level, entity: groupCopy });
  win.title = locName;
  win.baseTitle = locName;

  // Manage UI timeline visibility
  uiState.timelineVisible = !isSpecialProfile;

  // Manage timeline state per window
  if (timelinesMap) {
    let tl = typeof timelinesMap.get === "function" ? timelinesMap.get(win.id) : timelinesMap[win.id];
    if (!tl) {
      tl = createTimelineState(win.id);
      if (typeof timelinesMap.set === "function") {
        timelinesMap.set(win.id, tl);
      } else {
        timelinesMap[win.id] = tl;
      }
    }
    const prevMode = tl.currentMode;
    if (win.isObservation) {
      tl.currentMode = "obs";
    } else if (!isSpecialProfile) {
      tl.currentMode = "nwp";
    }
    if ((prevMode && prevMode !== tl.currentMode) || (previousGroupId && previousGroupId !== groupCopy.id)) {
      tl.loopRange = { active: false, start: null, end: null };
    }
    if (groupCopy.pacemaker) {
      tl.pacemakerId = groupCopy.pacemaker;
    } else {
      tl.pacemakerId = groupCopy.layers?.[0]?.id || null;
    }
    if (groupCopy.mode) {
      tl.timelineMode = groupCopy.mode;
    } else {
      tl.timelineMode = "review";
    }
    tl.wallClockCursor = win.wallClockCursor || null;
  }

  return win;
}

function inferGroupPrimaryModel(group) {
  if (!group) return null;
  if (group.model) return group.model;
  const layers = Array.isArray(group.layers) ? group.layers : [];
  const firstModel = layers.find((l) => l?.model)?.model;
  return firstModel || null;
}

function inferGroupPrimaryPath(group) {
  if (!group) return "";
  if (group.path) return group.path;
  const layers = Array.isArray(group.layers) ? group.layers : [];
  return layers.find((l) => l?.path)?.path || layers.find((l) => l?.element)?.element || group.id || "";
}

/**
 * Builds a dataset group descriptor representing one menu preset loaded into a window.
 */
export function createDatasetGroupDescriptor(group, overrideLevel = null) {
  if (!group) return null;
  const titleMeta = parseTitleTemplates(group.name || group.name_en || group.name_zh || "");
  const inferredDefLevel = group.defaultLevel ?? (titleMeta.hasLevel ? titleMeta.defaultLevel : null);
  const hasLevel = Boolean(
    group.hasLevel !== false &&
    (group.hasLevel === true ||
      inferredDefLevel != null ||
      (Array.isArray(group.levels) && group.levels.length > 0))
  );
  const resolvedLevel = hasLevel
    ? (overrideLevel ?? group.level ?? inferredDefLevel ?? (Array.isArray(group.levels) ? group.levels[0] : null))
    : null;
  const desc = {
    id: group.id || `group-${Date.now()}`,
    name: group.name || group.name_en || group.id || "Dataset",
    name_en: group.name_en || null,
    name_zh: group.name_zh || null,
    category: group.category || null,
    isObservation: Boolean(group.isObservation),
    hasLevel,
    level: resolvedLevel,
    defaultLevel: inferredDefLevel ?? resolvedLevel ?? null,
    levels: Array.isArray(group.levels) && group.levels.length > 0 ? [...group.levels] : null,
    model: inferGroupPrimaryModel(group) || titleMeta.defaultModel || null,
    path: inferGroupPrimaryPath(group),
    obsTimeline: group.obsTimeline ? { ...group.obsTimeline } : null,
    nwpTimeline: group.nwpTimeline ? { ...group.nwpTimeline } : null,
  };
  return desc;
}

/**
 * Returns the currently focused dataset group descriptor for a window or activeGroup.
 * Falls back cleanly to the activeGroup itself for single/legacy groups.
 */
export function getFocusedDatasetGroup(winOrGroup) {
  if (!winOrGroup) return null;
  const activeGroup = winOrGroup.activeGroup || winOrGroup;
  if (!activeGroup) return null;
  const list = Array.isArray(activeGroup.datasetGroups) ? activeGroup.datasetGroups : null;
  if (list && list.length > 0) {
    const targetId = activeGroup.focusedGroupId || winOrGroup.focusedGroupId;
    const found = targetId ? list.find((g) => g && g.id === targetId) : null;
    return found || list[0];
  }
  return activeGroup;
}

/**
 * Resolves which dataset group ID a layer (base or derived) belongs to.
 */
export function getLayerGroupId(layer, activeGroup = null, allLayers = []) {
  if (!layer) return null;
  if (layer.groupId) return layer.groupId;
  if (layer._sourceGroupId) return layer._sourceGroupId;

  const presetLayers = Array.isArray(activeGroup?.layers) ? activeGroup.layers : [];
  if (layer.id) {
    const matchInPreset = presetLayers.find((p) => p && p.id === layer.id);
    if (matchInPreset?.groupId || matchInPreset?._sourceGroupId) {
      return matchInPreset.groupId || matchInPreset._sourceGroupId;
    }
  }

  // Follow derivedFrom chain to parent layer (covers auto-derived HGT/TMP/SLP and user-added DTD/VOR/DIV)
  if (layer.derivedFrom) {
    const parentLive = Array.isArray(allLayers) ? allLayers.find((l) => l && l.id === layer.derivedFrom) : null;
    if (parentLive && parentLive !== layer) {
      const parentGid = parentLive.groupId || parentLive._sourceGroupId;
      if (parentGid) return parentGid;
    }
    const parentPreset = presetLayers.find((p) => p && p.id === layer.derivedFrom);
    if (parentPreset?.groupId || parentPreset?._sourceGroupId) {
      return parentPreset.groupId || parentPreset._sourceGroupId;
    }
  }

  const dGroups = Array.isArray(activeGroup?.datasetGroups) ? activeGroup.datasetGroups : [];
  if (dGroups.length > 1) {
    // Match derived/layer model to a dataset group when explicit groupId wasn't stamped
    const lModel = String(layer.model || "").toUpperCase();
    const lId = String(layer.id || "").toLowerCase();
    if (lModel === "UPPER_AIR" || lId.startsWith("upperair-") || lId.startsWith("contour-sounding-")) {
      const ua = dGroups.find((g) => g.model === "UPPER_AIR" || /upper|sounding|tlogp/i.test(String(g.id || g.category || "")));
      if (ua) return ua.id;
    }
    if (lModel === "SURFACE" || lModel === "SURFACE_ANALYSIS" || lId.startsWith("surface-") || lId.startsWith("contour-surface-")) {
      const sfc = dGroups.find((g) => g.model === "SURFACE" || /surface/i.test(String(g.id || g.category || "")));
      if (sfc) return sfc.id;
    }
    if (lModel === "SATELLITE" || layer.type === "image" || /fy4|fy2|sat/i.test(lId)) {
      const sat = dGroups.find((g) => g.model === "SATELLITE" || /fy4|fy2|sat/i.test(String(g.id || g.path || "")));
      if (sat) return sat.id;
    }
    if (lModel) {
      const byModel = dGroups.find((g) => String(g.model || "").toUpperCase() === lModel);
      if (byModel) return byModel.id;
    }
  }

  return dGroups[0]?.id || activeGroup?.id || null;
}

/**
 * Groups a window's flat layers list into dataset groups (with derived layers
 * nested under their parent dataset group) plus standalone basemap layers.
 */
export function groupWindowLayersByDataset(layers = [], activeGroup = null) {
  const safeLayers = Array.isArray(layers) ? layers : [];
  const baseLayers = [];
  const weatherEntries = [];

  safeLayers.forEach((layer, globalIndex) => {
    if (!layer) return;
    if (isBasemapLayer(layer)) {
      baseLayers.push({ layer, globalIndex });
    } else {
      weatherEntries.push({ layer, globalIndex });
    }
  });

  if (weatherEntries.length === 0) {
    return { groups: [], baseLayers };
  }

  const descriptors = Array.isArray(activeGroup?.datasetGroups) && activeGroup.datasetGroups.length > 0
    ? activeGroup.datasetGroups
    : (activeGroup?.id ? [createDatasetGroupDescriptor(activeGroup)] : []);
  const focusedId = activeGroup?.focusedGroupId || descriptors[0]?.id || null;

  const bucketMap = new Map();
  for (const desc of descriptors) {
    if (!desc?.id) continue;
    bucketMap.set(desc.id, {
      id: desc.id,
      meta: desc,
      isFocused: desc.id === focusedId,
      items: [],
    });
  }

  for (const entry of weatherEntries) {
    const gid = getLayerGroupId(entry.layer, activeGroup, safeLayers) || "__default__";
    if (!bucketMap.has(gid)) {
      const fallbackMeta = descriptors.find((d) => d.id === gid) || {
        id: gid,
        name: activeGroup?.name || entry.layer.name || "Dataset",
        name_en: activeGroup?.name_en || null,
        name_zh: activeGroup?.name_zh || null,
        isObservation: Boolean(activeGroup?.isObservation),
        hasLevel: activeGroup?.hasLevel !== false,
        level: entry.layer.level ?? activeGroup?.defaultLevel ?? null,
        levels: Array.isArray(activeGroup?.levels) ? activeGroup.levels : null,
        model: entry.layer.model || null,
      };
      bucketMap.set(gid, {
        id: gid,
        meta: fallbackMeta,
        isFocused: gid === focusedId || bucketMap.size === 0,
        items: [],
      });
    }
    bucketMap.get(gid).items.push(entry);
  }

  const groups = Array.from(bucketMap.values()).filter((g) => g.items.length > 0);
  // Ensure exactly one group is marked focused when groups exist
  if (groups.length > 0 && !groups.some((g) => g.isFocused)) {
    groups[0].isFocused = true;
  }
  return { groups, baseLayers };
}

/**
 * Snapshots the currently focused dataset group's live window state (level, model,
 * obs/nwp timeline) onto its descriptor so switching focus can restore it later.
 */
export function snapshotFocusedGroupState(win, timeline = null) {
  if (!win?.activeGroup) return;
  const activeGroup = win.activeGroup;
  if (!Array.isArray(activeGroup.datasetGroups) || activeGroup.datasetGroups.length === 0) return;
  const curId = activeGroup.focusedGroupId || win.focusedGroupId || activeGroup.datasetGroups[0]?.id;
  const curDesc = activeGroup.datasetGroups.find((g) => g && g.id === curId);
  if (!curDesc) return;

  if (curDesc.hasLevel !== false && win.level !== undefined && win.level !== null) {
    curDesc.level = win.level;
  }
  if (!curDesc.isObservation && win.model) {
    curDesc.model = win.model;
  }
  if (curDesc.isObservation) {
    if (win._obsTimeline) {
      curDesc.obsTimeline = {
        ...win._obsTimeline,
        stepLength: timeline?.currentStepLength ?? win._obsTimeline.stepLength ?? win.stepLength,
        files: Array.isArray(timeline?.rawObsFiles) && timeline.rawObsFiles.length > 0
          ? [...timeline.rawObsFiles]
          : (Array.isArray(win._obsTimeline.files) ? [...win._obsTimeline.files] : []),
      };
    }
  } else {
    curDesc.nwpTimeline = {
      ...(win._nwpTimeline || {}),
      period: win.period ?? 24,
      initCycle: timeline?.currentInitCycle || win.forecastCycle || win._nwpTimeline?.initCycle || null,
      cycles: Array.isArray(timeline?.forecastCycles) && timeline.forecastCycles.length > 0
        ? [...timeline.forecastCycles]
        : (Array.isArray(win._nwpTimeline?.cycles) ? [...win._nwpTimeline.cycles] : []),
      stepLength: timeline?.currentStepLength ?? win._nwpTimeline?.stepLength ?? win.stepLength ?? 6,
      discretePeriods: Array.isArray(timeline?.discretePeriods) && timeline.discretePeriods.length > 0
        ? [...timeline.discretePeriods]
        : (Array.isArray(win.discretePeriods) ? [...win.discretePeriods] : null),
    };
  }
}

/**
 * Switches the focused dataset group in a window so that group owns the NavBar
 * vertical/model selectors, ↑/↓ keys, and timeline configuration.
 */
export function setFocusedDatasetGroup(win, groupId, timeline = null) {
  if (!win?.activeGroup || !groupId) return null;
  const activeGroup = win.activeGroup;
  if (!Array.isArray(activeGroup.datasetGroups) || activeGroup.datasetGroups.length === 0) {
    return null;
  }
  const targetDesc = activeGroup.datasetGroups.find((g) => g && g.id === groupId);
  if (!targetDesc) return null;

  // Snapshot outgoing group state before switching
  const prevIsObs = Boolean(win.isObservation);
  if (activeGroup.focusedGroupId && activeGroup.focusedGroupId !== groupId) {
    snapshotFocusedGroupState(win, timeline);
  }

  activeGroup.focusedGroupId = targetDesc.id;
  win.focusedGroupId = targetDesc.id;

  // Sync window + activeGroup control properties to the focused dataset group
  win.isObservation = Boolean(targetDesc.isObservation);
  activeGroup.isObservation = Boolean(targetDesc.isObservation);
  if (timeline && prevIsObs !== win.isObservation) {
    timeline.loopRange = { active: false, start: null, end: null };
  }
  activeGroup.hasLevel = targetDesc.hasLevel !== false;
  activeGroup.defaultLevel = targetDesc.defaultLevel ?? null;
  if (Array.isArray(targetDesc.levels) && targetDesc.levels.length > 0) {
    activeGroup.levels = [...targetDesc.levels];
  } else {
    delete activeGroup.levels;
  }
  win.level = targetDesc.hasLevel === false ? null : (targetDesc.level ?? targetDesc.defaultLevel ?? null);
  if (targetDesc.model) {
    win.model = targetDesc.model;
  }
  return targetDesc;
}

/**
 * Removes a dataset group descriptor (and its overlaidGroupIds entry) from win.activeGroup
 * and shifts focus to the next remaining group if needed.
 */
export function removeDatasetGroupFromWindow(win, groupId, timeline = null) {
  if (!win?.activeGroup || !groupId) return null;
  const activeGroup = win.activeGroup;
  if (Array.isArray(activeGroup.layers)) {
    activeGroup.layers = activeGroup.layers.filter((l) => {
      if (!l) return false;
      const gid = l.groupId || l._sourceGroupId;
      return gid !== groupId;
    });
  }
  if (Array.isArray(activeGroup.overlaidGroupIds)) {
    activeGroup.overlaidGroupIds = activeGroup.overlaidGroupIds.filter((id) => id !== groupId);
  }
  if (Array.isArray(activeGroup.datasetGroups)) {
    activeGroup.datasetGroups = activeGroup.datasetGroups.filter((g) => g && g.id !== groupId);
    if (activeGroup.datasetGroups.length <= 1) {
      activeGroup.isOverlay = false;
    }
    // Recompute combined display names from remaining groups
    if (activeGroup.datasetGroups.length > 0) {
      activeGroup.name = activeGroup.datasetGroups.map((g) => g.name).filter(Boolean).join(" + ");
      if (activeGroup.datasetGroups.some((g) => g.name_en)) {
        activeGroup.name_en = activeGroup.datasetGroups.map((g) => g.name_en || g.name).filter(Boolean).join(" + ");
      }
      if (activeGroup.datasetGroups.some((g) => g.name_zh)) {
        activeGroup.name_zh = activeGroup.datasetGroups.map((g) => g.name_zh || g.name).filter(Boolean).join(" + ");
      }
      if (activeGroup.focusedGroupId === groupId || !activeGroup.datasetGroups.some((g) => g.id === activeGroup.focusedGroupId)) {
        return setFocusedDatasetGroup(win, activeGroup.datasetGroups[0].id, timeline);
      }
      return getFocusedDatasetGroup(win);
    }
  }
  return null;
}

function stampOverlayLayerMetadata(layer, sourceGroup, overrideLevel = null) {
  if (!layer || typeof layer !== "object") return layer;
  const copy = { ...layer };
  if (copy.isObservation === undefined) {
    copy.isObservation = Boolean(
      sourceGroup?.isObservation ||
      copy.model === "SURFACE" ||
      copy.model === "UPPER_AIR" ||
      copy.model === "SATELLITE" ||
      copy.model === "SWAN_PRODUCT" ||
      copy.model === "RADAR" ||
      copy.model === "CLDAS" ||
      copy.type === "station" ||
      copy.type === "image" ||
      copy.type === "event" ||
      copy.type === "profiler"
    );
  }
  if (!copy._sourceGroupId && sourceGroup?.id) {
    copy._sourceGroupId = sourceGroup.id;
  }
  if (!copy.groupId) {
    copy.groupId = copy._sourceGroupId || sourceGroup?.id || null;
  }
  if (copy._hasLevel === undefined) {
    copy._hasLevel = Boolean(
      sourceGroup?.hasLevel !== false &&
      copy.model !== "SURFACE" &&
      copy.level !== 0 &&
      (sourceGroup?.hasLevel === true || copy.level != null || sourceGroup?.defaultLevel != null)
    );
  }
  if (copy._hasLevel) {
    if (overrideLevel !== undefined && overrideLevel !== null) {
      copy.level = overrideLevel;
    } else if (copy.level === undefined || copy.level === null) {
      const resolvedLvl = sourceGroup?.defaultLevel ?? null;
      if (resolvedLvl !== null) copy.level = resolvedLvl;
    }
  }
  if (copy.isObservation && !copy.policy && !copy.config?.policy && !copy.render?.policy) {
    copy.policy = "hold";
  }
  return copy;
}

/**
 * Merges an incoming preset group into an existing active group for Overlay mode.
 * Preserves existing layers (including their cached sampleTimes), deduplicates by layer id,
 * stamps per-layer observation/level/policy metadata, and returns { mergedGroup, addedLayers }.
 */
export function mergePresetGroups(existingGroup, incomingGroup, overrideLevel = null) {
  if (!incomingGroup) return { mergedGroup: existingGroup || null, addedLayers: [] };
  if (!existingGroup || !Array.isArray(existingGroup.layers)) {
    const freshCopy = JSON.parse(JSON.stringify(incomingGroup));
    if (Array.isArray(freshCopy.layers)) {
      freshCopy.layers = freshCopy.layers.map((l) => {
        delete l.sampleTimes;
        delete l.obsFiles;
        return stampOverlayLayerMetadata(l, freshCopy, overrideLevel);
      });
    }
    return { mergedGroup: freshCopy, addedLayers: freshCopy.layers || [] };
  }

  const existingCopy = JSON.parse(JSON.stringify(existingGroup));
  const incomingCopy = JSON.parse(JSON.stringify(incomingGroup));

  const existingLayers = (existingCopy.layers || []).map((l) =>
    stampOverlayLayerMetadata(l, existingCopy, null)
  );
  const incomingLayers = (incomingCopy.layers || []).map((l) => {
    delete l.sampleTimes;
    delete l.obsFiles;
    return stampOverlayLayerMetadata(l, incomingCopy, overrideLevel);
  });

  const mergedLayers = [...existingLayers];
  for (const inc of incomingLayers) {
    const matchIdx = inc.id
      ? mergedLayers.findIndex((l) => l && l.id === inc.id)
      : -1;
    if (matchIdx !== -1) {
      mergedLayers[matchIdx] = inc;
    } else {
      mergedLayers.push(inc);
    }
  }

  const prevIds = Array.isArray(existingCopy.overlaidGroupIds)
    ? existingCopy.overlaidGroupIds
    : (existingCopy.id ? [existingCopy.id] : []);
  const alreadyOverlaid = Boolean(incomingCopy.id && prevIds.includes(incomingCopy.id));
  const overlaidGroupIds = alreadyOverlaid
    ? [...prevIds]
    : [...prevIds, ...(incomingCopy.id ? [incomingCopy.id] : [])];

  const combineNames = (a, b) => {
    const sa = String(a || "").trim();
    const sb = String(b || "").trim();
    if (!sa) return sb;
    if (!sb || alreadyOverlaid || sa.includes(sb)) return sa;
    return `${sa} + ${sb}`;
  };

  const incomingHasLevel = Boolean(
    incomingCopy.hasLevel !== false &&
    (incomingCopy.hasLevel === true ||
      incomingCopy.defaultLevel != null ||
      (Array.isArray(incomingCopy.levels) && incomingCopy.levels.length > 0))
  );

  const existingDatasetGroups = Array.isArray(existingCopy.datasetGroups) && existingCopy.datasetGroups.length > 0
    ? existingCopy.datasetGroups.map((g) => ({ ...g }))
    : [createDatasetGroupDescriptor(existingCopy)];
  const incomingDesc = createDatasetGroupDescriptor(incomingCopy, overrideLevel);
  const existingDescIdx = existingDatasetGroups.findIndex((g) => g && g.id === incomingDesc.id);
  const datasetGroups = [...existingDatasetGroups];
  if (existingDescIdx !== -1) {
    datasetGroups[existingDescIdx] = {
      ...datasetGroups[existingDescIdx],
      ...incomingDesc,
      obsTimeline: datasetGroups[existingDescIdx].obsTimeline || incomingDesc.obsTimeline,
      nwpTimeline: datasetGroups[existingDescIdx].nwpTimeline || incomingDesc.nwpTimeline,
    };
  } else {
    datasetGroups.push(incomingDesc);
  }

  // Decide which group receives initial focus after overlay:
  // - Obs + Obs: focus incoming if strictly finer cadence or if existing has no vertical level while incoming does.
  // - NWP + NWP: focus incoming.
  // - Obs -> NWP: focus incoming NWP so its forecast leads & levels are immediately controllable.
  // - NWP -> Obs: keep NWP unless existing has no vertical level while incoming does.
  const prevFocusedId = existingCopy.focusedGroupId || datasetGroups[0]?.id;
  const prevFocusedDesc = datasetGroups.find((g) => g.id === prevFocusedId) || datasetGroups[0];
  let shouldFocusIncoming = false;
  if (incomingDesc.isObservation && prevFocusedDesc?.isObservation) {
    const prevCadence = estimateCadenceMinutes(prevFocusedDesc.obsTimeline?.files || [], prevFocusedDesc.obsTimeline?.path || prevFocusedDesc.path || prevFocusedDesc.id);
    const incCadence = estimateCadenceMinutes([], incomingDesc.path || incomingDesc.id);
    if (incCadence < prevCadence || (!prevFocusedDesc.hasLevel && incomingDesc.hasLevel)) {
      shouldFocusIncoming = true;
    }
  } else if (!incomingDesc.isObservation) {
    shouldFocusIncoming = true;
  } else if (!prevFocusedDesc?.hasLevel && incomingDesc.hasLevel) {
    shouldFocusIncoming = true;
  }
  const nextFocusedId = shouldFocusIncoming ? incomingDesc.id : prevFocusedId;
  const activeFocusedDesc = datasetGroups.find((g) => g.id === nextFocusedId) || datasetGroups[0];

  const mergedGroup = {
    ...existingCopy,
    isOverlay: true,
    overlaidGroupIds,
    datasetGroups,
    focusedGroupId: activeFocusedDesc?.id || nextFocusedId,
    layers: mergedLayers,
    name: combineNames(existingCopy.name, incomingCopy.name),
    isObservation: Boolean(activeFocusedDesc?.isObservation),
  };

  if (existingCopy.name_en || incomingCopy.name_en) {
    mergedGroup.name_en = combineNames(existingCopy.name_en || existingCopy.name, incomingCopy.name_en || incomingCopy.name);
  }
  if (existingCopy.name_zh || incomingCopy.name_zh) {
    mergedGroup.name_zh = combineNames(existingCopy.name_zh || existingCopy.name, incomingCopy.name_zh || incomingCopy.name);
  }

  if (activeFocusedDesc?.hasLevel) {
    mergedGroup.hasLevel = true;
    mergedGroup.defaultLevel = activeFocusedDesc.level ?? activeFocusedDesc.defaultLevel ?? null;
    if (Array.isArray(activeFocusedDesc.levels) && activeFocusedDesc.levels.length > 0) {
      mergedGroup.levels = [...activeFocusedDesc.levels];
    } else {
      delete mergedGroup.levels;
    }
  } else if (incomingHasLevel) {
    mergedGroup.hasLevel = true;
    mergedGroup.defaultLevel = overrideLevel ?? incomingCopy.defaultLevel ?? existingCopy.defaultLevel ?? null;
    if (Array.isArray(incomingCopy.levels) && incomingCopy.levels.length > 0) {
      mergedGroup.levels = [...incomingCopy.levels];
    } else {
      delete mergedGroup.levels;
    }
  }

  return { mergedGroup, addedLayers: incomingLayers };
}

/**
 * Overlays a preset group onto an existing window without resetting its timeline,
 * observation cursor, step length, or existing weather layers.
 */
export function applyOverlayPresetToWindow(win, incomingGroup, overrideLevel = null, timelinesMap = null) {
  if (!win || !incomingGroup) return null;
  if (!win.activeGroup || !Array.isArray(win.activeGroup.layers) || win.activeGroup.layers.length === 0) {
    applyPresetToWindow(win, incomingGroup, overrideLevel, timelinesMap);
    return { mergedGroup: win.activeGroup, addedLayers: win.activeGroup?.layers || [] };
  }

  // Ensure existing group has a descriptor and snapshot its current timeline/level before merging
  if (!Array.isArray(win.activeGroup.datasetGroups) || win.activeGroup.datasetGroups.length === 0) {
    const baseDesc = createDatasetGroupDescriptor(win.activeGroup, win.level);
    win.activeGroup.datasetGroups = [baseDesc];
    win.activeGroup.focusedGroupId = baseDesc.id;
  }
  const existingTl = timelinesMap
    ? (typeof timelinesMap.get === "function" ? timelinesMap.get(win.id) : timelinesMap[win.id])
    : null;
  snapshotFocusedGroupState(win, existingTl);

  const { mergedGroup, addedLayers } = mergePresetGroups(win.activeGroup, incomingGroup, overrideLevel);
  win.activeGroup = mergedGroup;
  win.focusedGroupId = mergedGroup.focusedGroupId;

  const focusedDesc = getFocusedDatasetGroup(win);
  if (focusedDesc) {
    win.isObservation = Boolean(focusedDesc.isObservation);
    mergedGroup.isObservation = Boolean(focusedDesc.isObservation);
    if (!focusedDesc.isObservation && focusedDesc.model) {
      win.model = focusedDesc.model;
    }
  }
  if (focusedDesc?.hasLevel) {
    const nextLvl = focusedDesc.level ?? focusedDesc.defaultLevel;
    if (nextLvl !== undefined && nextLvl !== null) {
      win.level = nextLvl;
    }
  } else if (focusedDesc && focusedDesc.hasLevel === false) {
    win.level = null;
  }

  const rawLocName = (getGlobalLocale() === "zh" && mergedGroup.name_zh)
    ? mergedGroup.name_zh
    : (mergedGroup.name || mergedGroup.name_en || mergedGroup.id);
  const locName = resolveTitleTemplate(rawLocName, { model: win.model, level: win.level, entity: mergedGroup });
  win.title = locName;
  win.baseTitle = locName;

  const isSpecialProfile = shouldHideTimelineForGroup(mergedGroup);
  uiState.timelineVisible = !isSpecialProfile;

  if (timelinesMap) {
    let tl = typeof timelinesMap.get === "function" ? timelinesMap.get(win.id) : timelinesMap[win.id];
    if (!tl) {
      tl = createTimelineState(win.id);
      if (typeof timelinesMap.set === "function") {
        timelinesMap.set(win.id, tl);
      } else {
        timelinesMap[win.id] = tl;
      }
    }
    const prevMode = tl.currentMode;
    if (win.isObservation) {
      tl.currentMode = "obs";
    } else if (!isSpecialProfile) {
      tl.currentMode = "nwp";
    }
    if (prevMode && prevMode !== tl.currentMode) {
      tl.loopRange = { active: false, start: null, end: null };
    }
  }

  return { mergedGroup, addedLayers };
}

/**
 * Pure step calculator for advancing or reversing timeline steps in an isolated window timeline.
 */
export function stepWindowTimeline(tl, delta) {
  if (!tl) return null;
  const loopModeMismatch = Boolean(tl.loopRange?.mode && tl.loopRange.mode !== tl.currentMode);
  const loopActive = Boolean(!loopModeMismatch && tl.loopRange?.active && tl.loopRange?.start != null && tl.loopRange?.end != null);
  const loopStart = loopActive ? Math.min(tl.loopRange.start, tl.loopRange.end) : null;
  const loopEnd = loopActive ? Math.max(tl.loopRange.start, tl.loopRange.end) : null;

  if (tl.currentMode === "obs") {
    const useSlider = shouldUseObsTimeSlider({
      isObs: true,
      stepLength: tl.currentStepLength,
      obsViewMode: tl.obsViewMode,
      chipCount: tl.obsFiles?.length || 0,
    }) && Array.isArray(tl.sliderObsFiles) && tl.sliderObsFiles.length > 0;

    if (useSlider) {
      const files = tl.sliderObsFiles;
      const len = files.length;
      const curFile = tl.sliderObsFiles[tl.currentSliderObsIdx] ?? tl.obsFiles?.[tl.currentObsIdx] ?? "";
      let curIdx = tl.currentSliderObsIdx;
      if (typeof curIdx !== "number" || curIdx < 0 || curIdx >= len || (curFile && files[curIdx] !== curFile)) {
        curIdx = curFile ? files.indexOf(curFile) : len - 1;
        if (curIdx === -1) curIdx = len - 1;
      }
      let nextIdx = (curIdx + delta + len) % len;

      if (loopActive) {
        let minIdx = -1;
        let maxIdx = -1;
        for (let i = 0; i < len; i++) {
          let inRange = false;
          if (loopStart > 100000000) {
            const ts = parseTimestamp(files[i]);
            inRange = ts !== null && ts >= loopStart && ts <= loopEnd;
          } else {
            inRange = i >= loopStart && i <= loopEnd;
          }
          if (inRange) {
            if (minIdx === -1) minIdx = i;
            maxIdx = i;
          }
        }
        if (minIdx !== -1 && maxIdx !== -1 && minIdx <= maxIdx) {
          if (delta > 0) {
            nextIdx = (curIdx < minIdx || curIdx >= maxIdx) ? minIdx : curIdx + 1;
          } else if (delta < 0) {
            nextIdx = (curIdx <= minIdx || curIdx > maxIdx) ? maxIdx : curIdx - 1;
          }
        }
      }

      tl.currentSliderObsIdx = nextIdx;
      const file = files[nextIdx];
      const allFiltered = Array.isArray(tl.rawObsFiles) && tl.rawObsFiles.length > 0
        ? filterObsFilesByStep(tl.rawObsFiles, tl.currentStepLength, tl.isUpperAirMode)
        : files;
      tl.obsFiles = selectObsChipsWindow(allFiltered, file);
      const chipIdx = tl.obsFiles.indexOf(file);
      tl.currentObsIdx = chipIdx !== -1 ? chipIdx : Math.max(0, tl.obsFiles.length - 1);
      const fileTs = parseTimestamp(file);
      if (fileTs !== null) {
        tl.wallClockCursor = fileTs;
      }
      return {
        isObs: true,
        file,
        cursorTime: fileTs,
        _seq: ++tl.periodStepSeq,
      };
    }

    if (!tl.obsFiles || tl.obsFiles.length === 0) return null;
    const len = tl.obsFiles.length;
    let nextIdx = (tl.currentObsIdx + delta + len) % len;

    if (loopActive) {
      // Find range of indices in obsFiles within [loopStart, loopEnd]
      let minIdx = -1;
      let maxIdx = -1;
      for (let i = 0; i < len; i++) {
        let inRange = false;
        if (loopStart > 100000000) {
          const ts = parseTimestamp(tl.obsFiles[i]);
          inRange = ts !== null && ts >= loopStart && ts <= loopEnd;
        } else {
          inRange = i >= loopStart && i <= loopEnd;
        }
        if (inRange) {
          if (minIdx === -1) minIdx = i;
          maxIdx = i;
        }
      }
      if (minIdx !== -1 && maxIdx !== -1 && minIdx <= maxIdx) {
        if (delta > 0) {
          if (tl.currentObsIdx < minIdx || tl.currentObsIdx >= maxIdx) {
            nextIdx = minIdx;
          } else {
            nextIdx = tl.currentObsIdx + 1;
          }
        } else if (delta < 0) {
          if (tl.currentObsIdx <= minIdx || tl.currentObsIdx > maxIdx) {
            nextIdx = maxIdx;
          } else {
            nextIdx = tl.currentObsIdx - 1;
          }
        }
      }
    }

    tl.currentObsIdx = nextIdx;
    const file = tl.obsFiles[tl.currentObsIdx];
    const fileTs = parseTimestamp(file);
    if (fileTs !== null) {
      tl.wallClockCursor = fileTs;
    }
    return {
      isObs: true,
      file,
      cursorTime: fileTs,
      _seq: ++tl.periodStepSeq,
    };
  } else {
    if (!tl.discretePeriods || tl.discretePeriods.length === 0) return null;
    const len = tl.discretePeriods.length;
    const stepDir = delta >= 0 ? 1 : -1;
    const numSteps = Math.max(1, Math.abs(delta));
    let nextIdx = (typeof tl.currentPeriodIdx === "number" && tl.currentPeriodIdx >= 0) ? tl.currentPeriodIdx : 0;

    const isPeriodDisabled = (p) => {
      if (!tl.disabledPeriods) return false;
      const numP = Number(p);
      return Array.isArray(tl.disabledPeriods)
        ? (tl.disabledPeriods.includes(p) || tl.disabledPeriods.includes(numP))
        : (tl.disabledPeriods instanceof Set ? (tl.disabledPeriods.has(p) || tl.disabledPeriods.has(numP)) : false);
    };

    if (loopActive) {
      const cycleTs = tl.currentInitCycle ? parseTimestamp(tl.currentInitCycle) : null;
      const validLoopIndices = [];
      for (let i = 0; i < len; i++) {
        const p = Number(tl.discretePeriods[i]);
        if (isPeriodDisabled(tl.discretePeriods[i])) continue;
        let inRange = false;
        if (loopStart > 100000000 && cycleTs) {
          const validTs = cycleTs + p * 3600 * 1000;
          inRange = validTs >= loopStart && validTs <= loopEnd;
        } else {
          inRange = p >= loopStart && p <= loopEnd;
        }
        if (inRange) {
          validLoopIndices.push(i);
        }
      }
      if (validLoopIndices.length >= 2) {
        const curPos = validLoopIndices.indexOf(tl.currentPeriodIdx);
        if (delta > 0) {
          if (curPos === -1 || curPos >= validLoopIndices.length - 1) {
            nextIdx = validLoopIndices[0];
          } else {
            nextIdx = validLoopIndices[curPos + 1];
          }
        } else if (delta < 0) {
          if (curPos <= 0) {
            nextIdx = validLoopIndices[validLoopIndices.length - 1];
          } else {
            nextIdx = validLoopIndices[curPos - 1];
          }
        }
        tl.currentPeriodIdx = nextIdx;
        const p = tl.discretePeriods[tl.currentPeriodIdx];
        const validTs = cycleTs ? (cycleTs + Number(p) * 3600 * 1000) : null;
        tl.wallClockCursor = validTs;
        return {
          isObs: false,
          period: p,
          cycle: tl.currentInitCycle,
          cursorTime: validTs,
          _seq: ++tl.periodStepSeq,
        };
      }
    }

    const hasDisabled = Boolean(
      tl.disabledPeriods && (Array.isArray(tl.disabledPeriods) ? tl.disabledPeriods.length > 0 : true)
    );

    if (hasDisabled) {
      for (let s = 0; s < numSteps; s++) {
        let found = false;
        for (let attempt = 0; attempt < len; attempt++) {
          nextIdx = (nextIdx + stepDir + len) % len;
          const p = tl.discretePeriods[nextIdx];
          const numP = Number(p);
          const isDisabled = Array.isArray(tl.disabledPeriods)
            ? (tl.disabledPeriods.includes(p) || tl.disabledPeriods.includes(numP))
            : (tl.disabledPeriods instanceof Set ? (tl.disabledPeriods.has(p) || tl.disabledPeriods.has(numP)) : false);
          if (!isDisabled) {
            found = true;
            break;
          }
        }
        if (!found) {
          nextIdx = (nextIdx + stepDir + len) % len;
        }
      }
    } else {
      nextIdx = (tl.currentPeriodIdx + delta + len * Math.ceil(Math.abs(delta) / len)) % len;
    }

    tl.currentPeriodIdx = nextIdx;
    const p = tl.discretePeriods[tl.currentPeriodIdx];
    if (tl.currentInitCycle) {
      const cycleTs = parseTimestamp(tl.currentInitCycle);
      if (cycleTs) {
        tl.wallClockCursor = cycleTs + Number(p) * 3600 * 1000;
      }
    }
    return {
      isObs: false,
      period: p,
      cycle: tl.currentInitCycle,
      cursorTime: tl.wallClockCursor,
      _seq: ++tl.periodStepSeq,
    };
  }
}

/**
 * Split-mode sweep coalescing.
 *
 * One ←/→ keypress in a shared split allocation (step/time/level/model)
 * fans out to a full sweep: one fetch + contour + raster pass PER visible
 * window, awaited sequentially. A sweep takes far longer than the 150ms key-
 * repeat throttle, so holding the key stacks N sweeps × M windows of
 * fetch/compute/memory. The per-window loadSeq guard only discards stale
 * results AFTER the fetch, so the work is still spent.
 *
 * Every shared sweep recomputes ALL visible windows from the latest intent,
 * so an older sweep may stop issuing loads once a newer shared sweep starts
 * without ever leaving a window uncovered. Single-window loads never touch
 * the generation and are unaffected.
 */
export function beginSharedSweep(tab) {
  if (!tab || typeof tab !== "object") return 0;
  const gen = (Number.isFinite(tab._sweepGen) ? tab._sweepGen : 0) + 1;
  tab._sweepGen = gen;
  return gen;
}

export function sharedSweepAlive(tab, gen) {
  if (!tab || typeof tab !== "object" || !gen) return true;
  return tab._sweepGen === gen;
}
