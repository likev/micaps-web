import { getAdjacentTimeSteps } from "../ui/timeSlider.js";
import { fetchGridData, fetchGridBinaryStream, fetchStationObservations, warmServerCache, gridParams } from "../api/catalogApi.js";
import { isCached, fetchJson } from "../api/apiClient.js";
import { getLayersForWindow } from "../ui/layerControl.js";
import { isSatelliteLayer, collectSatelliteItems } from "./satellitePrefetch.js";
import { getPrefetchConfig } from "../config/presets.js";
import { resolveLayerTime, parseTimestamp } from "../utils/timeResolver.js";

export const VERTICAL_LEVELS = [1000, 925, 850, 700, 500, 400, 300, 200, 100];

const prefetchTimers = new Map(); // winKey -> timer
const windowGenerations = new Map(); // winKey -> monotonic int

export function getWindowPrefetchGen(win) {
  const key = prefetchWinKey(win);
  return windowGenerations.get(key) || 0;
}

// Single key resolution shared by schedule + cancel. A mismatch here would
// silently miss the cancel (stale timer keeps a dead win + gridData alive
// past window close), so both paths must resolve through this helper.
export function prefetchWinKey(win) {
  return win?.id || (win?.winIdx !== undefined ? `w-${win.winIdx}` : "default");
}
let lastPrefetchStats = {
  timestamp: 0,
  prefetchedCount: 0,
  successfulCount: 0,
  cachedCount: 0,
  targets: null,
};

// Live per-window timeline resolver (Svelte era). The legacy global
// timelineState singleton no longer tracks the focused window (legacy
// setTimelineMode never fires since the Svelte refactor), so left/right
// targets resolved from it are frozen at defaults — prefetching wrong
// periods / mock obs files while up/down (static VERTICAL_LEVELS + live
// win.level) kept working. App.svelte registers a resolver reading the
// live per-window store; when absent we fall back to the legacy global
// (keeps unit tests and legacy callers working).
let liveTimelineResolver = null;
export function setLiveTimelineResolver(fn) {
  liveTimelineResolver = typeof fn === "function" ? fn : null;
}
export function getLiveTimelineResolver() {
  return liveTimelineResolver;
}
function resolveLiveSteps(win) {
  try {
    const live = liveTimelineResolver ? liveTimelineResolver(win?.id) : null;
    if (live && (Array.isArray(live.discretePeriods) || Array.isArray(live.obsFiles))) {
      return getAdjacentTimeSteps(live);
    }
  } catch {}
  return null;
}

/**
 * Normalizes input direction(s) into canonical direction names ('left', 'right', 'up', 'down').
 * Maps 'prev' -> 'left' and 'next' -> 'right'.
 *
 * @param {string|string[]} [directions]
 * @returns {Set<string>|null} Set of canonical directions, or null if no restriction
 */
export function normalizeDirections(directions) {
  if (!directions) return null;
  const list = Array.isArray(directions) ? directions : [directions];
  const set = new Set();
  for (const d of list) {
    if (!d) continue;
    const lower = String(d).trim().toLowerCase();
    if (lower === "prev" || lower === "left") set.add("left");
    else if (lower === "next" || lower === "right") set.add("right");
    else if (lower === "up") set.add("up");
    else if (lower === "down") set.add("down");
  }
  return set.size > 0 ? set : null;
}

/**
 * Computes prefetch targets for directional axes based on the window state.
 * If options.directions is specified (e.g. ['prev'] or ['next']), only items for those
 * directions will be resolved, leaving others empty.
 *
 * @param {Object} win - Window instance
 * @param {Object} [options] - Optional overrides (e.g. mock timelineSteps, directions)
 * @returns {Object} { left, right, up, down }
 */
export function getPrefetchTargets(win, options = {}) {
  if (!win) {
    return { left: null, right: null, up: null, down: null };
  }

  const timelineSteps = options.timelineSteps || resolveLiveSteps(win) || getAdjacentTimeSteps();
  const mode = timelineSteps.mode || (win.isObservation ? "obs" : "nwp");
  const activeGroup = win.activeGroup;

  // Retrieve active window weather layers
  let winLayers = [];
  if (Array.isArray(win.layers) && win.layers.length > 0) {
    winLayers = win.layers;
  } else if (Array.isArray(activeGroup?.layers) && activeGroup.layers.length > 0) {
    winLayers = activeGroup.layers;
  } else {
    try {
      if (typeof getLayersForWindow === "function") {
        const stored = getLayersForWindow(win) || [];
        const weatherLayers = stored.filter((l) => l.element || l.model || l.type === "station" || l.type === "contour" || l.type === "image" || l.type === "raster");
        if (weatherLayers.length > 0) {
          winLayers = weatherLayers;
        }
      }
    } catch {}
  }

  const hasRasterActive = (element, model) => {
    const matched = winLayers.find(
      (l) => (l.element === element && l.model === model) || (l.type === "raster" && l.model === model)
    );
    return Boolean(matched?.config?.showRaster || matched?.render?.showRaster);
  };

  const allowed = normalizeDirections(options.directions);
  const shouldFetchLeft = !allowed || allowed.has("left");
  const shouldFetchRight = !allowed || allowed.has("right");
  const shouldFetchUp = !allowed || allowed.has("up");
  const shouldFetchDown = !allowed || allowed.has("down");

  const targets = {
    left: { direction: "left", mode, items: [] },
    right: { direction: "right", mode, items: [] },
    up: { direction: "up", mode, items: [] },
    down: { direction: "down", mode, items: [] },
  };

  // Satellite detection & prefetch target resolution
  const satLayers = winLayers.filter((l) => isSatelliteLayer(l, win));
  const hasSatellite = isSatelliteLayer(null, win) || satLayers.length > 0;

  if (hasSatellite) {
    const targetLayers = satLayers.length > 0 ? satLayers : [{
      model: win.model || "SATELLITE",
      element: win.element,
      path: win.path || win.activeGroup?.path || "SATELLITE/FY4B/L1/CHINA",
      type: win.type || "contour",
    }];

    for (const satLayer of targetLayers) {
      const satRes = collectSatelliteItems(win, satLayer, timelineSteps, options.directions, options);
      if (satRes.left?.length) targets.left.items.push(...satRes.left);
      if (satRes.right?.length) targets.right.items.push(...satRes.right);
      if (satRes.up?.length) targets.up.items.push(...satRes.up);
      if (satRes.down?.length) targets.down.items.push(...satRes.down);
      if (satRes.upLevel !== null) targets.up.level = satRes.upLevel;
      if (satRes.downLevel !== null) targets.down.level = satRes.downLevel;
    }
  }

  // ── 1. Left & Right (Time steps) ──────────────────────────────────────────
  if (mode === "nwp" && !hasSatellite) {
    const cycle = win.forecastCycle || timelineSteps.periods?.cycle;
    const curPeriod = timelineSteps.periods?.current ?? win.period ?? 24;
    const prevPeriod = timelineSteps.periods?.prev;
    const nextPeriod = timelineSteps.periods?.next;

    targets.left.period = prevPeriod;
    targets.right.period = nextPeriod;
    targets.left.cycle = cycle;
    targets.right.cycle = cycle;

    if (cycle) {
      if (shouldFetchLeft && prevPeriod !== null && prevPeriod !== undefined && prevPeriod !== curPeriod) {
        targets.left.items = collectNwpItems(win, prevPeriod, cycle, hasRasterActive, "left");
      }
      if (shouldFetchRight && nextPeriod !== null && nextPeriod !== undefined && nextPeriod !== curPeriod) {
        targets.right.items = collectNwpItems(win, nextPeriod, cycle, hasRasterActive, "right");
      }
    }
  } else {
    // Observation mode
    const curObsFile = timelineSteps.obsFiles?.current ?? win.obsTime;
    const prevObsFile = timelineSteps.obsFiles?.prev;
    const nextObsFile = timelineSteps.obsFiles?.next;

    targets.left.obsFile = prevObsFile;
    targets.right.obsFile = nextObsFile;

    // Collect non-satellite observation items
    if (shouldFetchLeft && prevObsFile && prevObsFile !== curObsFile) {
      targets.left.items.push(...collectObsItems(win, prevObsFile, "left"));
    }
    if (shouldFetchRight && nextObsFile && nextObsFile !== curObsFile) {
      targets.right.items.push(...collectObsItems(win, nextObsFile, "right"));
    }
  }

  // ── 2. Up & Down (Vertical levels) ────────────────────────────────────────
  let supportsLevels = false;
  if (activeGroup) {
    // Explicit preset configuration contract: hasLevel === true
    supportsLevels = Boolean(activeGroup.hasLevel);
  } else if (win.model === "SURFACE" || win.level === 0) {
    supportsLevels = false;
  } else if (win.model === "UPPER_AIR" || (!win.isObservation && win.level !== null && win.level > 0)) {
    supportsLevels = true;
  }

  if (supportsLevels) {
    // G2 fix: prioritize activeGroup.levels over static VERTICAL_LEVELS
    const levels = Array.isArray(activeGroup?.levels) && activeGroup.levels.length > 0
      ? activeGroup.levels
      : VERTICAL_LEVELS;
    const curLevel = win.level ?? (activeGroup?.hasLevel ? (activeGroup.defaultLevel ?? levels[0]) : levels[0]);
    let idx = levels.findIndex((x) => String(x) === String(curLevel));
    if (idx === -1) idx = levels.indexOf(Number(curLevel));
    if (idx === -1) idx = levels.findIndex((x) => String(x) === String(activeGroup?.defaultLevel));
    if (idx === -1) idx = 0;

    const upLevel = idx + 1 < levels.length ? levels[idx + 1] : null;
    const downLevel = idx - 1 >= 0 ? levels[idx - 1] : null;

    if (targets.up.level === undefined || targets.up.level === null) {
      targets.up.level = upLevel;
    }
    if (targets.down.level === undefined || targets.down.level === null) {
      targets.down.level = downLevel;
    }

    if (!hasSatellite) {
      if (shouldFetchUp && upLevel !== null) {
        if (mode === "nwp") {
          const cycle = win.forecastCycle || timelineSteps.periods?.cycle;
          const curPeriod = timelineSteps.periods?.current ?? win.period ?? 24;
          if (cycle) {
            targets.up.items = collectNwpItems(win, curPeriod, cycle, hasRasterActive, "up", upLevel);
          }
        } else {
          const curObsFile = timelineSteps.obsFiles?.current ?? win.obsTime;
          if (curObsFile) {
            targets.up.items = collectObsItems(win, curObsFile, "up", upLevel);
          }
        }
      }

      if (shouldFetchDown && downLevel !== null) {
        if (mode === "nwp") {
          const cycle = win.forecastCycle || timelineSteps.periods?.cycle;
          const curPeriod = timelineSteps.periods?.current ?? win.period ?? 24;
          if (cycle) {
            targets.down.items = collectNwpItems(win, curPeriod, cycle, hasRasterActive, "down", downLevel);
          }
        } else {
          const curObsFile = timelineSteps.obsFiles?.current ?? win.obsTime;
          if (curObsFile) {
            targets.down.items = collectObsItems(win, curObsFile, "down", downLevel);
          }
        }
      }
    }
  }

  return targets;
}

function collectNwpItems(win, targetPeriod, cycle, hasRasterActive, direction, overrideLevel = null) {
  const items = [];
  const activeGroup = win.activeGroup;
  const file = `${cycle}.${String(targetPeriod).padStart(3, "0")}`;

  if (activeGroup && Array.isArray(activeGroup.layers) && activeGroup.layers.length > 0) {
    for (const layer of activeGroup.layers) {
      if (layer.type === "timeheight" || layer.type === "lineheight" || layer.type === "hovmoller") {
        continue;
      }
      if (layer.derivedFrom) {
        if (layer.path && layer.path.includes("/api/derived/")) {
          if (layer.model !== "SURFACE" && layer.model !== "UPPER_AIR") {
            items.push({ type: "grid", path: layer.path, file, direction, level: layer.level, period: targetPeriod });
          }
          continue;
        }
        // Skip derived contour layers computed from station observations
        if (layer.model === "SURFACE" || layer.model === "UPPER_AIR") {
          continue;
        }
        // NWP VOR/DIV derived layers: prefetch parent WIND field
        const elem = (layer.element || "").toUpperCase();
        const isNoLevel = activeGroup.hasLevel === false;
        if (elem === "VOR" || elem === "DIV") {
          const model = layer.model || win.model || "ECMWF_HR";
          const lvl =
            overrideLevel !== null
              ? overrideLevel
              : (layer.level !== undefined && layer.level !== null
                  ? ((layer.model === "SURFACE" || layer.level === 0) ? null : layer.level)
                  : (isNoLevel ? null : (win.level ?? (activeGroup.hasLevel ? activeGroup.defaultLevel : 500))));

          const path = lvl ? `${model}/WIND/${lvl}` : `${model}/WIND`;
          items.push({ type: "grid", path, file, direction, level: lvl, period: targetPeriod });
          // Note: VOR/DIV rasters are computed client-side from the parent wind vector grid (JSON),
          // so no server-side binary stream fetch is required or consumed for derived kinematic rasters.
        }
        continue;
      }
      if (layer.type === "contour" || layer.type === "wind") {
        const model = layer.model || win.model || "ECMWF_HR";
        const element = layer.element || win.element || "TMP";
        const isNoLevel = activeGroup.hasLevel === false;
        let lvl =
          overrideLevel !== null
            ? overrideLevel
            : (layer.level !== undefined && layer.level !== null
                ? ((layer.model === "SURFACE" || layer.level === 0) ? null : layer.level)
                : (isNoLevel ? null : (win.level ?? (activeGroup.hasLevel ? activeGroup.defaultLevel : 500))));
        if (layer.model === "SURFACE" || layer.level === 0) lvl = null;

        const path = layer.path || (lvl ? `${model}/${element}/${lvl}` : `${model}/${element}`);
        items.push({ type: "grid", path, file, direction, level: lvl, period: targetPeriod });
        if (layer.render?.showRaster || layer.config?.showRaster || hasRasterActive(element, model)) {
          items.push({ type: "binary", path, file, direction, level: lvl, period: targetPeriod });
        }
      }
    }
  } else {
    // Single NWP field
    const model = win.model || "ECMWF_HR";
    const element = win.element || "TMP";
    const isVortDiv = element === "VOR" || element === "DIV";
    const isNoLevel = win?.activeGroup?.hasLevel === false || win?.model === "SURFACE" || win?.level === null;
    const lvl = overrideLevel !== null ? overrideLevel : (isNoLevel ? null : (win.level ?? 500));
    const path = isVortDiv
      ? (lvl ? `${model}/WIND/${lvl}` : `${model}/WIND`)
      : (lvl ? `${model}/${element}/${lvl}` : `${model}/${element}`);
    items.push({ type: "grid", path, file, direction, level: lvl, period: targetPeriod });
  }

  return items;
}

function resolveOverlayObsFileForLayer(layer, targetObsFile, activeGroup) {
  if (!activeGroup?.isOverlay) return targetObsFile;
  if (Array.isArray(layer?.sampleTimes) && layer.sampleTimes.length > 0) {
    if (layer.sampleTimes.includes(targetObsFile)) return targetObsFile;
    const targetMs = parseTimestamp(targetObsFile);
    if (targetMs === null) return null;
    const match = resolveLayerTime({
      ...layer,
      policy: layer.policy || layer.config?.policy || "hold",
      sampleTimes: layer.sampleTimes,
    }, targetMs);
    if (!match?.sampleFile || match.sampleFile === layer.file) return null;
    return match.sampleFile;
  }
  // Avoid prefetching satellite-prefixed filenames against non-satellite station paths
  if (typeof targetObsFile === "string" && /^C\d{3}_|FY4|FY2/i.test(targetObsFile) && layer?.model !== "SATELLITE") {
    return null;
  }
  return targetObsFile;
}

function collectObsItems(win, targetObsFile, direction, overrideLevel = null) {
  const items = [];
  const activeGroup = win.activeGroup;

  if (activeGroup && Array.isArray(activeGroup.layers) && activeGroup.layers.length > 0) {
    for (const layer of activeGroup.layers) {
      if (layer.type === "station") {
        const layerFile = resolveOverlayObsFileForLayer(layer, targetObsFile, activeGroup);
        if (!layerFile) continue;
        const model = layer.model || win.model || "SURFACE";
        const element = layer.element || win.element || "PLOT";
        const isTLogP = element === "TLOGP" || (layer.path && layer.path.includes("TLOGP"));
        let lvl = isTLogP ? null : (overrideLevel !== null ? overrideLevel : (activeGroup.isOverlay ? layer.level : (win.level ?? layer.level)));

        const obsPath = isTLogP
          ? (layer.path || "UPPER_AIR/TLOGP")
          : model === "UPPER_AIR" && lvl
            ? `UPPER_AIR/${element}/${lvl}`
            : (layer.path || (model === "UPPER_AIR" ? `UPPER_AIR/${element}/${lvl || 500}` : `${model}/${element}`));

        items.push({ type: "station", path: obsPath, file: layerFile, direction, level: lvl });
      } else if (layer.type === "tlogp" || (layer.model === "UPPER_AIR" && layer.element === "TLOGP")) {
        const activeStationId = layer.config?.stationId || win?.tlogpStation || layer.stationId || "58362";

        // 1. Station Sounding Profile JSON
        items.push({
          type: "tlogp",
          path: "UPPER_AIR/TLOGP",
          file: targetObsFile,
          station: activeStationId,
          direction,
        });

        // 2. Sounding Station Network GeoJSON
        items.push({
          type: "station",
          path: "UPPER_AIR/TLOGP",
          file: targetObsFile,
          direction,
        });
      }
    }
  } else {
    // Single Observation product
    const model = win.model || "SURFACE";
    const element = win.element || "PLOT_GLOBAL_3H";
    const lvl = overrideLevel !== null ? overrideLevel : win.level;
    const obsPath =
      model === "SURFACE"
        ? `SURFACE/${element}`
        : (model === "UPPER_AIR" ? `UPPER_AIR/${element}/${lvl || 500}` : `${model}/${element}`);

    items.push({ type: "station", path: obsPath, file: targetObsFile, direction, level: lvl });
  }

  return items;
}

/**
 * Immediately triggers prefetching of surrounding Left/Right/Up/Down data.
 * All requests run in the background with silent error catching.
 *
 * @param {Object} [win] - Target window instance
 * @param {Object} [options] - Optional overrides (e.g. directions: ['prev'] or ['next'])
 * @returns {Promise<Object>} Statistics of prefetched items
 */
export async function prefetchSurroundingData(win, options = {}) {
  if (!win) {
    try {
      const { getActiveWindow } = await import("../ui/tabWindowManager.js");
      win = getActiveWindow?.();
    } catch {}
  }
  if (!win) return { prefetchedCount: 0, successfulCount: 0, cachedCount: 0, targets: null };

  const effectiveDirections = options.directions || win.prefetchDirections || null;
  const targets = getPrefetchTargets(win, { ...options, directions: effectiveDirections });

  if (win.prefetchDirections) {
    win.prefetchDirections = null;
  }

  const allItems = [
    ...(targets.left?.items || []),
    ...(targets.right?.items || []),
    ...(targets.up?.items || []),
    ...(targets.down?.items || []),
  ];

  // Deduplicate items
  const seen = new Set();
  const uniqueItems = [];
  for (const item of allItems) {
    const key = `${item.type}:${item.path}:${item.file}:${item.level || ""}:${item.station || ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueItems.push(item);
    }
  }

  if (uniqueItems.length === 0) {
    lastPrefetchStats = {
      timestamp: Date.now(),
      prefetchedCount: 0,
      successfulCount: 0,
      cachedCount: 0,
      targets,
    };
    return lastPrefetchStats;
  }

  // Partition items: satellite items go to server-warm only, other items go to client data cache
  const serverWarmItems = [];
  const clientFetchItems = [];
  for (const item of uniqueItems) {
    if (item.type === "sat-grid" || item.type === "sat-image") {
      serverWarmItems.push(item);
    } else {
      clientFetchItems.push(item);
    }
  }

  const prefetchCfg = getPrefetchConfig();
  const scope = prefetchWinKey(win);
  const gen = options.gen ?? (windowGenerations.get(scope) || 1);

  // Warm server cache for satellite items (no browser data cache footprint)
  let serverWarmPromise = null;
  if (serverWarmItems.length > 0 && prefetchCfg.serverWarm !== false) {
    serverWarmPromise = warmServerCache(serverWarmItems, {
      scope,
      gen,
      maxItems: prefetchCfg.maxItems,
    }).catch(() => null);
  }

  // Filter out client items already cached within TTL (Fix G4: includes level and date params)
  let cachedCount = 0;
  const itemsToFetch = clientFetchItems.filter((item) => {
    let cached = false;
    if (item.type === "grid") {
      cached = isCached("/api/data/grid", gridParams(item.path, item.file, item.level, { date: item.date }));
    } else if (item.type === "binary") {
      cached = isCached("/api/data/grid/binary", gridParams(item.path, item.file, item.level, { date: item.date }));
    } else if (item.type === "station") {
      cached = isCached("/api/data/station", { path: item.path, file: item.file });
    } else if (item.type === "tlogp") {
      cached = isCached("/api/data/tlogp", { file: item.file, station: item.station });
    }
    if (cached) {
      cachedCount++;
      return false;
    }
    return true;
  });

  const clientFetchPromise = Promise.allSettled(
    itemsToFetch.map(async (item) => {
      try {
        if (item.type === "grid") {
          return await fetchGridData(item.path, item.file, item.level, { date: item.date });
        } else if (item.type === "binary") {
          return await fetchGridBinaryStream(item.path, item.file, item.level, { date: item.date });
        } else if (item.type === "station") {
          return await fetchStationObservations(item.path, item.file);
        } else if (item.type === "tlogp") {
          return await fetchJson("/api/data/tlogp", { file: item.file, station: item.station });
        }
      } catch (err) {
        // Silent catch: prefetch is best-effort and must not throw or alert
        return null;
      }
    })
  );

  const [clientResults] = await Promise.all([clientFetchPromise, serverWarmPromise]);
  const newSuccessCount = clientResults.filter((r) => r.status === "fulfilled" && r.value !== null).length;
  const successfulCount = cachedCount + newSuccessCount + serverWarmItems.length;

  lastPrefetchStats = {
    timestamp: Date.now(),
    prefetchedCount: uniqueItems.length,
    fetchedCount: itemsToFetch.length + serverWarmItems.length,
    successfulCount,
    cachedCount,
    targets,
  };

  return lastPrefetchStats;
}

/**
 * Schedules debounced prefetch (default 150ms) per window to ensure prefetch triggers once after state settles.
 *
 * @param {Object} [win] - Target window instance
 * @param {number} [delayMs=150] - Debounce delay in milliseconds
 * @param {Object} [options] - Optional prefetch options (e.g. { directions: ['next'] })
 */
export function schedulePrefetch(win, delayMs = 150, options = {}) {
  const winKey = prefetchWinKey(win);
  if (prefetchTimers.has(winKey)) {
    clearTimeout(prefetchTimers.get(winKey));
    prefetchTimers.delete(winKey);
  }
  const nextGen = (windowGenerations.get(winKey) || 0) + 1;
  windowGenerations.set(winKey, nextGen);
  const opts = { ...(options || {}), gen: nextGen };
  if (win) {
    // Direction hints are single-use: an explicit options.directions wins,
    // otherwise consume a pending win.prefetchDirections (set per keyboard
    // time-step). Either way the stored hint is cleared so a stale direction
    // never leaks into an unrelated later prefetch (e.g. a left-step hint
    // restricting a subsequent level-step prefetch to one time axis).
    if (opts.directions === undefined && win.prefetchDirections) {
      opts.directions = win.prefetchDirections;
    }
    win.prefetchDirections = null;
  }
  const timer = setTimeout(() => {
    prefetchTimers.delete(winKey);
    prefetchSurroundingData(win, opts).catch(() => {});
  }, delayMs);
  prefetchTimers.set(winKey, timer);
}

export function cancelScheduledPrefetch(win = null) {
  if (win) {
    const winKey = prefetchWinKey(win);
    if (prefetchTimers.has(winKey)) {
      clearTimeout(prefetchTimers.get(winKey));
      prefetchTimers.delete(winKey);
    }
  } else {
    for (const timer of prefetchTimers.values()) {
      clearTimeout(timer);
    }
    prefetchTimers.clear();
    windowGenerations.clear();
  }
}

export function getLastPrefetchStats() {
  return lastPrefetchStats;
}
