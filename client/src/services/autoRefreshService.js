// autoRefreshService.js - Silent 1-minute auto-refresh polling for observations and NWP cycles
import { fetchTree } from "../api/catalogApi.js";
import { resolveForecastCycles } from "../utils/timelineSync.js";
import { parseTimestamp } from "../utils/timeResolver.js";
import {
  filterObsFilesByStep,
  getObsTreeLimit,
  isSatelliteGroup,
} from "../ui/timeline/timelineMath.js";
import {
  getFocusedDatasetGroup,
  shouldHideTimelineForGroup,
} from "../lib/services/appWorkflow.js";
import { checkAndRefreshPluginPreset } from "../plugins/pluginHost.js";

export const AUTO_REFRESH_INTERVAL_MS = 60 * 1000;

const inFlightWindowKeys = new Set();

function parseCycleNumber(cycle) {
  const digits = String(cycle || "").replace(/[^\d]/g, "");
  if (digits.length >= 10) {
    return parseInt(digits.slice(0, 10), 10);
  }
  if (digits.length === 8) {
    return parseInt(`20${digits}`, 10);
  }
  return NaN;
}

export function compareCycleStrings(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const na = parseCycleNumber(a);
  const nb = parseCycleNumber(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
    return na - nb;
  }
  return String(a).localeCompare(String(b));
}

function isFileNewer(candidateFile, currentFile) {
  if (!candidateFile) return false;
  if (!currentFile) return true;
  if (candidateFile === currentFile) return false;
  const candTs = parseTimestamp(candidateFile);
  const curTs = parseTimestamp(currentFile);
  if (candTs !== null && curTs !== null) {
    return candTs > curTs;
  }
  return String(candidateFile).localeCompare(String(currentFile)) > 0;
}

/**
 * Returns true only when the window is currently positioned at the latest
 * available scan (observation) or latest init cycle (NWP forecast).
 * If the user scrubbed backward into history or selected an older cycle,
 * auto-refresh must NOT yank them forward.
 */
export function isWindowAtLatestScan(win, timeline = null) {
  if (!win || !win.activeGroup) return false;
  if (shouldHideTimelineForGroup(win.activeGroup)) return false;
  if (win.activeGroup.isPlugin) {
    // Plugin presets without a registered timeline are always eligible;
    // plugin presets WITH an observation/NWP timeline follow the same latest-scan gate.
    const hasObs = Array.isArray(timeline?.obsFiles) && timeline.obsFiles.length > 0;
    const hasCycles = Array.isArray(timeline?.forecastCycles) && timeline.forecastCycles.length > 0;
    if (!hasObs && !hasCycles) return true;
  }

  const isObs = Boolean(win.isObservation || timeline?.currentMode === "obs");
  if (isObs) {
    const obsFiles = Array.isArray(timeline?.obsFiles) && timeline.obsFiles.length > 0
      ? timeline.obsFiles
      : (Array.isArray(win._obsTimeline?.files) ? win._obsTimeline.files : []);
    if (obsFiles.length === 0) return false;

    if (Array.isArray(timeline?.obsFiles) && timeline.obsFiles.length > 0) {
      if (typeof timeline.currentObsIdx === "number" && timeline.currentObsIdx < timeline.obsFiles.length - 1) {
        return false;
      }
    }
    if (Array.isArray(timeline?.sliderObsFiles) && timeline.sliderObsFiles.length > 0) {
      if (
        typeof timeline.currentSliderObsIdx === "number" &&
        timeline.currentSliderObsIdx < timeline.sliderObsFiles.length - 1
      ) {
        return false;
      }
    }

    const currentFile = win.obsTime || obsFiles[timeline?.currentObsIdx ?? (obsFiles.length - 1)] || win._obsTimeline?.file || null;
    if (!currentFile) return false;

    const latestDisplayed = obsFiles[obsFiles.length - 1];
    if (latestDisplayed && currentFile !== latestDisplayed) {
      const curTs = parseTimestamp(currentFile);
      const latTs = parseTimestamp(latestDisplayed);
      if (curTs !== null && latTs !== null) {
        if (curTs < latTs) return false;
      } else {
        return false;
      }
    }
    return true;
  }

  // NWP mode: latest init cycle is cycles[0]
  const cycles = Array.isArray(timeline?.forecastCycles) ? timeline.forecastCycles : [];
  const currentCycle = timeline?.currentInitCycle || win.forecastCycle || null;
  if (!currentCycle || cycles.length === 0) return false;
  return currentCycle === cycles[0];
}

export function resolveObsRefreshTarget(win, timeline = null) {
  if (!win || !win.activeGroup) return null;
  const focused = getFocusedDatasetGroup(win) || win.activeGroup;
  const groupLayers = Array.isArray(win.activeGroup.layers) ? win.activeGroup.layers : [];
  const focusedId = win.activeGroup.focusedGroupId || win.focusedGroupId || focused?.id;
  const focusedLayers = (win.activeGroup.isOverlay && focusedId)
    ? groupLayers.filter((l) => l && (l.groupId === focusedId || l._sourceGroupId === focusedId))
    : groupLayers;

  const primaryLayer =
    focusedLayers.find((l) => l && !l.derivedFrom && l.type !== "pmtiles") ||
    focusedLayers[0] ||
    groupLayers[0] ||
    null;

  let obsPath = win._obsTimelinePath || win._obsTimeline?.path || null;
  if (!obsPath && primaryLayer) {
    if (primaryLayer.path && !String(primaryLayer.path).includes("/api/derived/")) {
      obsPath = primaryLayer.path;
    } else if (primaryLayer.model === "UPPER_AIR") {
      obsPath = `UPPER_AIR/${primaryLayer.element || "PLOT"}/${primaryLayer.level || win.level || 500}`;
    } else if (primaryLayer.model && primaryLayer.element) {
      obsPath = `${primaryLayer.model}/${primaryLayer.element}`;
    }
  }
  if (!obsPath && focused?.path) {
    obsPath = focused.path;
  }
  if (!obsPath) return null;

  const isSat = Boolean(
    isSatelliteGroup(focused) ||
    primaryLayer?.model === "SATELLITE" ||
    /SATELLITE|FY4|FY2/i.test(String(obsPath))
  );
  const isUpper = Boolean(
    timeline?.isUpperAirMode ||
    win._obsTimeline?.isUpper ||
    (!isSat && (focused?.model === "UPPER_AIR" || primaryLayer?.model === "UPPER_AIR" || /UPPER_AIR|TLOGP/i.test(String(obsPath))))
  );

  const currentFile =
    win.obsTime ||
    win._obsTimeline?.file ||
    (Array.isArray(timeline?.obsFiles) && timeline.obsFiles.length > 0
      ? timeline.obsFiles[timeline.currentObsIdx ?? (timeline.obsFiles.length - 1)]
      : null) ||
    null;

  let channelPrefix = null;
  if (typeof currentFile === "string") {
    const chMatch = currentFile.match(/^(C\d{3}_)/i);
    if (chMatch) channelPrefix = chMatch[1].toUpperCase();
  }
  if (!channelPrefix && isSat && /FY4/i.test(String(obsPath)) && Number.isFinite(Number(win.level))) {
    const chNum = Number(win.level);
    if (chNum >= 1 && chNum <= 36) {
      channelPrefix = `C${String(chNum).padStart(3, "0")}_`;
    }
  }

  let level = null;
  if (isSat && Number.isFinite(Number(win.level))) {
    level = Number(win.level);
  } else if (isUpper && !/\/\d+$/.test(String(obsPath)) && Number.isFinite(Number(win.level))) {
    level = Number(win.level);
  }

  const defaultStep = isUpper ? 12 : (isSat ? 0.25 : 3);
  const stepLength = parseFloat(timeline?.currentStepLength ?? win.stepLength ?? win._obsTimeline?.stepLength) || defaultStep;

  return {
    obsPath,
    level,
    channelPrefix,
    isUpper,
    isSat,
    stepLength,
    currentFile,
  };
}

export function resolveNwpRefreshTarget(win) {
  if (!win || !win.activeGroup) return null;
  const groupLayers = Array.isArray(win.activeGroup.layers) ? win.activeGroup.layers : [];
  const focusedId = win.activeGroup.focusedGroupId || win.focusedGroupId;
  const candidateLayers = (win.activeGroup.isOverlay && focusedId)
    ? groupLayers.filter((l) => l && (l.groupId === focusedId || l._sourceGroupId === focusedId))
    : groupLayers;

  const layer =
    candidateLayers.find((l) =>
      l && (l.type === "contour" || l.type === "wind" || l.type === "lineheight" || l.type === "hovmoller")
    ) ||
    groupLayers.find((l) =>
      l && (l.type === "contour" || l.type === "wind" || l.type === "lineheight" || l.type === "hovmoller")
    ) ||
    null;

  const model = layer?.model || win.model || "ECMWF_HR";
  const rawElement = layer?.element || win.element || "TMP";
  const element = ["VOR", "DIV"].includes(rawElement) ? "WIND" : rawElement;
  const targetLevel = win.activeGroup?.hasLevel === false ? null : (win.level ?? 500);
  return { model, element, targetLevel };
}

/**
 * Checks catalog for a newer observation file or NWP init cycle for `win`.
 * Only triggers `onReload` when:
 *  - auto-refresh is enabled
 *  - not paused by playback, History Mode, or hidden tab
 *  - user is already at the latest scan / init cycle
 *  - catalog returns a strictly newer file / init cycle
 * Otherwise performs zero redraws or state mutations.
 */
export async function checkAndAutoRefreshWindow(win, ctx = {}) {
  const {
    enabled = false,
    isPlaying = false,
    historyMode = false,
    isDocumentHidden = (typeof document !== "undefined" ? Boolean(document.hidden) : false),
    timeline = null,
    fetchTreeFn = fetchTree,
    resolveForecastCyclesFn = resolveForecastCycles,
    onReload = null,
  } = ctx;

  if (!enabled) return { refreshed: false, reason: "disabled" };
  if (historyMode) return { refreshed: false, reason: "history-mode" };
  if (isPlaying) return { refreshed: false, reason: "playing" };
  if (isDocumentHidden) return { refreshed: false, reason: "tab-hidden" };
  if (!win || !win.activeGroup) return { refreshed: false, reason: "no-group" };
  if (shouldHideTimelineForGroup(win.activeGroup)) {
    return { refreshed: false, reason: "unsupported-group" };
  }
  if (!isWindowAtLatestScan(win, timeline)) {
    return { refreshed: false, reason: "not-at-latest" };
  }

  const winKey = win.id || win;
  if (inFlightWindowKeys.has(winKey)) {
    return { refreshed: false, reason: "in-flight" };
  }

  const seqAtStart = win.loadSeq || 0;
  inFlightWindowKeys.add(winKey);
  try {
    if (win.activeGroup.isPlugin) {
      const pluginRes = await checkAndRefreshPluginPreset(win.activeGroup, {
        winId: win.id,
        period: win.period,
        level: win.level,
        obsTime: win.obsTime,
        cycle: win.forecastCycle,
        stepLength: win.stepLength,
      });
      return pluginRes;
    }
    const isObs = Boolean(win.isObservation || timeline?.currentMode === "obs");
    if (isObs) {
      const target = resolveObsRefreshTarget(win, timeline);
      if (!target?.obsPath) {
        return { refreshed: false, reason: "no-obs-path" };
      }

      const entries = await fetchTreeFn(target.obsPath, getObsTreeLimit(target.obsPath), {
        bypassCache: true,
        level: target.level,
      });
      if (!Array.isArray(entries) || entries.length === 0) {
        return { refreshed: false, reason: "empty-catalog" };
      }

      let names = entries
        .map((e) => (typeof e === "string" ? e : e?.name))
        .filter((n) => typeof n === "string" && n.length > 0);

      if (target.channelPrefix) {
        const chMatches = names.filter((n) => n.toUpperCase().startsWith(target.channelPrefix));
        if (chMatches.length > 0) names = chMatches;
      }

      const valid = Array.from(new Set(names.filter((n) => parseTimestamp(n) !== null))).sort((a, b) => {
        const ta = parseTimestamp(a);
        const tb = parseTimestamp(b);
        if (ta !== null && tb !== null && ta !== tb) return ta - tb;
        return a.localeCompare(b);
      });
      if (valid.length === 0) {
        return { refreshed: false, reason: "empty-catalog" };
      }

      const filtered = filterObsFilesByStep(valid, target.stepLength, target.isUpper);
      const effectiveList = filtered.length > 0 ? filtered : valid;
      const newestFile = effectiveList[effectiveList.length - 1];

      if (!isFileNewer(newestFile, target.currentFile)) {
        return { refreshed: false, reason: "up-to-date", latestFile: newestFile };
      }

      // Bail out if user navigated, scrubbed, or triggered another load while polling
      if ((win.loadSeq || 0) !== seqAtStart || !isWindowAtLatestScan(win, timeline)) {
        return { refreshed: false, reason: "superseded" };
      }

      if (typeof onReload === "function") {
        await onReload({
          win,
          mode: "obs",
          latestFile: newestFile,
          previousFile: target.currentFile,
          isReload: true,
          preserveStep: true,
          preserveVisibility: true,
          silent: true,
        });
      }
      return {
        refreshed: true,
        mode: "obs",
        latestFile: newestFile,
        previousFile: target.currentFile,
      };
    }

    // NWP mode
    const nwpTarget = resolveNwpRefreshTarget(win);
    if (!nwpTarget) return { refreshed: false, reason: "no-nwp-target" };

    const cycles = await resolveForecastCyclesFn(
      nwpTarget.model,
      nwpTarget.element,
      nwpTarget.targetLevel,
      true
    );
    if (!Array.isArray(cycles) || cycles.length === 0) {
      return { refreshed: false, reason: "empty-catalog" };
    }

    const newestCycle = cycles[0];
    const currentCycle = timeline?.currentInitCycle || win.forecastCycle || "";
    if (!newestCycle || !currentCycle || compareCycleStrings(newestCycle, currentCycle) <= 0) {
      return { refreshed: false, reason: "up-to-date", latestCycle: newestCycle };
    }

    if ((win.loadSeq || 0) !== seqAtStart || !isWindowAtLatestScan(win, timeline)) {
      return { refreshed: false, reason: "superseded" };
    }

    if (typeof onReload === "function") {
      await onReload({
        win,
        mode: "nwp",
        latestCycle: newestCycle,
        previousCycle: currentCycle,
        cycles,
        isReload: true,
        preserveStep: true,
        preserveVisibility: true,
        silent: true,
      });
    }
    return {
      refreshed: true,
      mode: "nwp",
      latestCycle: newestCycle,
      previousCycle: currentCycle,
    };
  } catch (err) {
    console.warn("[AutoRefresh] Check failed:", err);
    return { refreshed: false, reason: "error", error: err };
  } finally {
    inFlightWindowKeys.delete(winKey);
  }
}
