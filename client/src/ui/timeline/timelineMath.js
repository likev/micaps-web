import { parseTimestamp } from "../../utils/timeResolver.js";

export const MAX_OBS_CHIPS = 10;

export function findClosestFile(files, target) {
  if (!Array.isArray(files) || files.length === 0) return "";
  if (files.includes(target)) return target;
  if (!target || typeof target !== "string") return files[files.length - 1];

  const targetMs = parseTimestamp(target);
  if (targetMs === null) return files[files.length - 1];

  let closest = files[files.length - 1];
  let minDiff = Infinity;
  for (const f of files) {
    const fMs = parseTimestamp(f);
    if (fMs !== null) {
      const diff = Math.abs(fMs - targetMs);
      if (diff < minDiff) {
        minDiff = diff;
        closest = f;
      }
    }
  }
  return closest;
}

export function selectObsChipsWindow(files, targetFile = "") {
  if (!Array.isArray(files) || files.length <= MAX_OBS_CHIPS) {
    return Array.isArray(files) ? [...files] : [];
  }
  const idx = targetFile ? files.indexOf(targetFile) : -1;
  if (idx === -1) {
    return files.slice(-MAX_OBS_CHIPS);
  }
  let start = Math.max(0, idx - Math.floor(MAX_OBS_CHIPS / 2));
  if (start + MAX_OBS_CHIPS > files.length) {
    start = files.length - MAX_OBS_CHIPS;
  }
  return files.slice(start, start + MAX_OBS_CHIPS);
}

/**
 * Returns tree limit for catalog queries and retention window so high-cadence
 * datasets (satellite, radar, 10min surface) retain enough history for 12h/24h steps.
 */
export function getObsTreeLimit(path = "") {
  const s = String(path || "").toUpperCase();
  // 5m / 6m / 10m / 15m products need ~1000-2400 files to span 10 days (10 chips @ 24h step)
  if (
    s.includes("SATELLITE") ||
    s.includes("FY4") ||
    s.includes("SWAN") ||
    s.includes("RADAR") ||
    s.includes("10MIN") ||
    s.includes("5MIN") ||
    s.includes("1MIN") ||
    s.includes("WIND_PROFILER") ||
    s.includes("LIGHTNING")
  ) {
    return 1000;
  }
  // 1h products (FY2G, CLDAS, PLOT_ALL) need >= 240 files to span 10 days
  if (s.includes("FY2") || s.includes("CLDAS") || s.includes("1H") || s.includes("PLOT_ALL")) {
    return 300;
  }
  return 100;
}

export const MAX_OVERLAY_HOLD_AGE_MINUTES = 24 * 60;

/**
 * Computes scrubber track positions (0..100%) for observation files.
 * Uses linear wall-clock spacing for normal continuous histories, and compresses
 * huge empty archive gaps (>24h & >20% of total span, e.g. stray 2-month-old files)
 * to ~6% of track width so recent continuous scans keep ~94% of the slider bar.
 */
export function computeScrubberTimelineMeta(files = [], parseTsFn = parseTimestamp) {
  const n = Array.isArray(files) ? files.length : 0;
  if (n === 0) {
    return { positions: [], timestamps: [], minTs: 0, maxTs: 0, usesTime: false, gaps: [] };
  }
  const timestamps = files.map((f) => parseTsFn(f));
  const valid = timestamps.filter((ts) => ts !== null && Number.isFinite(ts));
  const usesTime = valid.length === n && n > 1 && Math.max(...valid) > Math.min(...valid);
  if (!usesTime) {
    const positions = files.map((_, i) => (n <= 1 ? 100 : (i / (n - 1)) * 100));
    return { positions, timestamps, minTs: 0, maxTs: 0, usesTime: false, gaps: [] };
  }

  const minTs = Math.min(...valid);
  const maxTs = Math.max(...valid);
  const totalSpan = Math.max(1, maxTs - minTs);

  const positiveDiffs = [];
  for (let i = 1; i < n; i++) {
    const dt = timestamps[i] - timestamps[i - 1];
    if (dt > 0) positiveDiffs.push(dt);
  }
  const sortedDiffs = [...positiveDiffs].sort((a, b) => a - b);
  const medianDt = sortedDiffs.length > 0 ? sortedDiffs[Math.floor(sortedDiffs.length / 2)] : 0;
  const gapThreshold = Math.max(24 * 3600 * 1000, medianDt * 24);

  const gapIndices = new Set();
  let nonGapSpan = 0;
  for (let i = 1; i < n; i++) {
    const dt = Math.max(0, timestamps[i] - timestamps[i - 1]);
    if (dt > gapThreshold && dt > totalSpan * 0.2) {
      gapIndices.add(i);
    } else {
      nonGapSpan += dt;
    }
  }

  if (gapIndices.size === 0) {
    const positions = timestamps.map((ts) => ((ts - minTs) / totalSpan) * 100);
    return { positions, timestamps, minTs, maxTs, usesTime: true, gaps: [] };
  }

  const compressedGapWeight = Math.max(medianDt * 2, nonGapSpan * 0.06, 1);
  const cum = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const dt = Math.max(0, timestamps[i] - timestamps[i - 1]);
    cum[i] = cum[i - 1] + (gapIndices.has(i) ? compressedGapWeight : dt);
  }
  const totalVisual = Math.max(1, cum[n - 1]);
  const positions = cum.map((v) => (v / totalVisual) * 100);
  const gaps = Array.from(gapIndices).map((i) => ({
    index: i,
    startPct: positions[i - 1],
    endPct: positions[i],
    hours: Math.round((timestamps[i] - timestamps[i - 1]) / 3600000),
  }));

  return { positions, timestamps, minTs, maxTs, usesTime: true, gaps };
}

/** Step options (hours) offered by the step-length select; sub-hourly for satellite/radar/high-cadence. */
export const OBS_RANGE_WINDOW_OPTIONS = [3, 6, 24, 0];

export function isRadarOrHighCadenceGroup(group) {
  if (!group) return false;
  const matchHighStr = (val) =>
    /SWAN|RADAR|LIGHTNING_10MIN|PLOT_10MIN|PLOT_5MIN|PLOT_TRAFFIC_5MIN|1MIN|APCP_10MIN|WIND_PROFILER/i.test(String(val || ""));
  if (typeof group === "string") return matchHighStr(group);
  if (
    matchHighStr(group.id) ||
    matchHighStr(group.name) ||
    matchHighStr(group.path) ||
    matchHighStr(group.model) ||
    matchHighStr(group.category)
  ) {
    return true;
  }
  const layers = Array.isArray(group.layers) ? group.layers : [];
  return layers.some(
    (l) =>
      l?.model === "SWAN_PRODUCT" ||
      l?.model === "RADAR" ||
      l?.model === "WIND_PROFILER" ||
      matchHighStr(l?.path) ||
      matchHighStr(l?.element) ||
      matchHighStr(l?.id)
  );
}

export function getObsStepOptions({ isUpper = false, isSatellite = false, isRadar = false, isHighCadence = false, path = "" } = {}) {
  if (isUpper) return [12, 24, 6];
  if (isSatellite) return [0.25, 0.5, 1, 3, 6, 12, 24];
  if (isRadar || isHighCadence || isRadarOrHighCadenceGroup(path)) {
    if (/10MIN/i.test(String(path || ""))) {
      return [1 / 6, 0.5, 1, 3, 6, 12, 24];
    }
    return [0.1, 0.25, 0.5, 1, 3, 6, 12, 24];
  }
  return [1, 3, 6, 12, 24];
}

export function formatStepLabel(step) {
  const n = parseFloat(step);
  if (!(n > 0)) return "";
  return n < 1 ? `${Math.round(n * 60)}min` : `${n}h`;
}

/**
 * Estimates the native observation cadence (in minutes) from a list of filenames,
 * falling back to path/group heuristics when fewer than 2 timestamped files exist.
 */
export function estimateCadenceMinutes(files = [], path = "") {
  if (Array.isArray(files) && files.length >= 2) {
    const timestamps = files
      .slice(-30)
      .map((f) => parseTimestamp(f))
      .filter((t) => typeof t === "number" && Number.isFinite(t))
      .sort((a, b) => a - b);
    const diffs = [];
    for (let i = 1; i < timestamps.length; i++) {
      const diffMin = (timestamps[i] - timestamps[i - 1]) / 60000;
      if (diffMin > 0.5) diffs.push(diffMin);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      return diffs[Math.floor(diffs.length / 2)];
    }
  }
  const s = String(path || "").toUpperCase();
  if (/SWAN|RADAR|5MIN|6MIN|1MIN/.test(s)) return 6;
  if (/10MIN|LIGHTNING_10MIN/.test(s)) return 10;
  if (/FY4|FY-4/.test(s)) return 15;
  if (/FY2|FY-2|CLDAS|1H|PLOT_ALL|LIGHTNING_1H/.test(s)) return 60;
  if (/UPPER_AIR|TLOGP/.test(s)) return 720;
  if (/SATELLITE/.test(s)) return 15;
  return 180;
}

/**
 * Filters observation files to a time range window (in hours) anchored at the latest scan.
 * Expands backward if activeFile falls earlier than the cutoff. rangeHours <= 0 returns all files.
 */
export function filterObsFilesByRangeWindow(files, rangeHours = 6, activeFile = "") {
  if (!Array.isArray(files) || files.length === 0) return [];
  const hours = Number(rangeHours);
  if (!Number.isFinite(hours) || hours <= 0) {
    return [...files];
  }
  const latestMs = parseTimestamp(files[files.length - 1]);
  if (latestMs === null) {
    return [...files];
  }
  let cutoffMs = latestMs - hours * 3600000;
  if (activeFile && files.includes(activeFile)) {
    const activeMs = parseTimestamp(activeFile);
    if (activeMs !== null && activeMs < cutoffMs) {
      cutoffMs = activeMs;
    }
  }
  const inWindow = files.filter((f) => {
    const ts = parseTimestamp(f);
    return ts === null || ts >= cutoffMs;
  });
  return inWindow.length > 0 ? inWindow : [...files];
}

/**
 * Determines whether observation timeline should render the continuous scrubbable time slider
 * instead of discrete 10-chip tabs.
 */
export function shouldUseObsTimeSlider({ isObs = false, stepLength = 3, obsViewMode = "auto", chipCount = 0 } = {}) {
  if (!isObs) return false;
  if (obsViewMode === "slider") return true;
  if (obsViewMode === "chips") return false;
  const step = parseFloat(stepLength);
  return (Number.isFinite(step) && step > 0 && step < 1) || chipCount > MAX_OBS_CHIPS;
}

/** True when a preset group carries FY-4B / FY-2G / satellite imagery layers. */
export function isSatelliteGroup(group) {
  if (!group) return false;
  const matchSatStr = (val) => /SATELLITE|FY4|FY-4|FY2|FY-2/i.test(String(val || ""));
  if (typeof group === "string") return matchSatStr(group);
  if (
    matchSatStr(group.id) ||
    matchSatStr(group.name) ||
    matchSatStr(group.path) ||
    matchSatStr(group.model) ||
    matchSatStr(group.category)
  ) {
    return true;
  }
  const layers = Array.isArray(group.layers) ? group.layers : [];
  return layers.some(
    (l) =>
      l?.model === "SATELLITE" ||
      l?.type === "image" ||
      matchSatStr(l?.path) ||
      matchSatStr(l?.element) ||
      matchSatStr(l?.id)
  );
}

export function getPeriodsForStep(step = 6) {
  const stepNum = parseInt(step, 10) || 6;
  const periods = [0];
  if (stepNum === 1) {
    for (let p = 1; p <= 36; p += 1) periods.push(p);
    for (let p = 39; p <= 72; p += 3) periods.push(p);
  } else if (stepNum === 3) {
    for (let p = 3; p <= 72; p += 3) periods.push(p);
    for (let p = 78; p <= 120; p += 6) periods.push(p);
  } else if (stepNum === 6) {
    for (let p = 6; p <= 120; p += 6) periods.push(p);
    for (let p = 132; p <= 240; p += 12) periods.push(p);
  } else if (stepNum === 12) {
    for (let p = 12; p <= 240; p += 12) periods.push(p);
  } else if (stepNum === 24) {
    for (let p = 24; p <= 240; p += 24) periods.push(p);
  } else {
    for (let p = stepNum; p <= 120; p += stepNum) periods.push(p);
  }
  return periods;
}

/**
 * Step backward by interval from the latest candidate file, preserving the
 * newest observation and ensuring candidate files spaced by >= stepHours.
 */
export function stepBackwardByInterval(candidates, stepHours) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const picked = [];
  let lastTimeMs = 0;
  const minIntervalMs = stepHours * 3600000 - 60000;
  for (let i = candidates.length - 1; i >= 0; i--) {
    const file = candidates[i];
    const timeMs = parseTimestamp(file);
    if (timeMs !== null) {
      if (lastTimeMs === 0 || Math.abs(lastTimeMs - timeMs) >= minIntervalMs) {
        picked.push(file);
        lastTimeMs = timeMs;
      }
    } else {
      picked.push(file);
    }
  }
  return picked.reverse();
}

export function filterObsFilesByStep(files, stepHours, isUpper = false) {
  if (!Array.isArray(files) || files.length === 0) return [];

  // Steps are expressed in hours; fractional values (0.25 = 15 min) are allowed for sub-hourly products.
  const stepNum = parseFloat(stepHours) || (isUpper ? 12 : 3);

  const getFileHour = (f) => {
    if (typeof f === "string" && f.length >= 10 && /^\d+$/.test(f.slice(0, 10))) {
      return parseInt(f.slice(8, 10), 10);
    }
    const ms = parseTimestamp(f);
    if (ms !== null) {
      return new Date(ms).getUTCHours();
    }
    return -1;
  };
  const getFileMin = (f) => {
    if (typeof f === "string" && f.length >= 12 && /^\d+$/.test(f.slice(0, 12))) {
      return parseInt(f.slice(10, 12), 10);
    }
    const ms = parseTimestamp(f);
    if (ms !== null) {
      return new Date(ms).getUTCMinutes();
    }
    return 0;
  };

  if (isUpper) {
    if (stepNum === 12 || stepNum === 24) {
      if (stepNum === 24) {
        const filtered24 = files.filter((f) => getFileHour(f) === 8);
        if (filtered24.length > 0) return filtered24;
      }
      // ONLY select 08:00 and 20:00 (UTC+8), filter out 14:00 and 02:00
      const filtered = files.filter((f) => {
        const h = getFileHour(f);
        return h === 8 || h === 20;
      });
      return filtered.length > 0 ? filtered : files.filter((f) => {
        const h = getFileHour(f);
        return h !== 2 && h !== 14;
      });
    } else if (stepNum === 6) {
      // 6h upper-air runs: 02:00, 08:00, 14:00, 20:00 (UTC+8)
      const filtered = files.filter((f) => {
        const h = getFileHour(f);
        return h === 2 || h === 8 || h === 14 || h === 20;
      });
      return filtered.length > 0 ? filtered : [...files];
    }
  }

  // Sub-hourly step (e.g. 6 min radar, 10 min lightning, 15 min FY-4B): keep files on the step grid when possible,
  // otherwise step backward by interval so off-grid scans (e.g. :02, :08, :14) still honor the requested step.
  if (stepNum < 1) {
    const stepMin = Math.max(1, Math.round(stepNum * 60));
    const aligned = files.filter((f) => getFileMin(f) % stepMin === 0);
    if (aligned.length >= 2) return aligned;
    const steppedSub = stepBackwardByInterval(files, stepNum);
    return steppedSub.length >= 2 ? steppedSub : [...files];
  }

  // 1h on sub-hourly data (satellite 15 min, radar 6 min): keep the on-the-hour files only.
  if (stepNum === 1) {
    const hourly = files.filter((f) => getFileMin(f) === 0);
    return hourly.length >= 2 ? hourly : [...files];
  }

  // 3h interval on the hour: prefer standard clock grid (00, 03, 06, 09, 12, 15, 18, 21),
  // fallback to synoptic 3h (02, 05, 08, 11, 14, 17, 20, 23) for surface stations.
  if (stepNum === 3) {
    const standard3 = files.filter((f) => getFileMin(f) === 0 && getFileHour(f) % 3 === 0);
    if (standard3.length >= 2) return standard3;
    const synoptic3 = files.filter((f) => getFileMin(f) === 0 && ((getFileHour(f) + 1) % 3 === 0));
    if (synoptic3.length >= 2) return synoptic3;
  }

  // 6h interval on the hour: prefer standard clock grid (00, 06, 12, 18),
  // fallback to surface synoptic 6h (02, 08, 14, 20).
  if (stepNum === 6) {
    const standard6 = files.filter((f) => getFileMin(f) === 0 && getFileHour(f) % 6 === 0);
    if (standard6.length >= 2) return standard6;
    const synoptic6 = files.filter((f) => {
      const h = getFileHour(f);
      return (h === 2 || h === 8 || h === 14 || h === 20) && getFileMin(f) === 0;
    });
    if (synoptic6.length >= 2) return synoptic6;
  }

  // Fallback for general or arbitrary hourly step: always restrict to on-the-hour files
  // when available so sub-hourly data never lands on :30 / :15.
  const hourlyFiles = files.filter((f) => getFileMin(f) === 0);
  const candidates = hourlyFiles.length >= 2 ? hourlyFiles : files;

  // 12h interval on the hour: prefer standard clock grid (00, 12),
  // fallback to surface synoptic 12h (08, 20), or backward-stepped candidates.
  if (stepNum === 12) {
    const standard12 = files.filter((f) => getFileMin(f) === 0 && getFileHour(f) % 12 === 0);
    const synoptic12 = files.filter((f) => (getFileHour(f) === 8 || getFileHour(f) === 20) && getFileMin(f) === 0);
    const stepped12 = stepBackwardByInterval(candidates, 12);
    if (standard12.length >= 2 && standard12.length >= stepped12.length) return standard12;
    if (synoptic12.length >= 2 && synoptic12.length >= stepped12.length) return synoptic12;
    if (stepped12.length >= 2) return stepped12;
    if (standard12.length >= 2) return standard12;
    if (synoptic12.length >= 2) return synoptic12;
    if (stepped12.length > 0) return stepped12;
    if (standard12.length > 0) return standard12;
    if (synoptic12.length > 0) return synoptic12;
  }

  // 24h interval on the hour: prefer standard midnight (00:00),
  // fallback to surface synoptic 24h (08:00), or backward-stepped candidates.
  if (stepNum === 24) {
    const standard24 = files.filter((f) => getFileMin(f) === 0 && getFileHour(f) === 0);
    const synoptic24 = files.filter((f) => getFileHour(f) === 8 && getFileMin(f) === 0);
    const stepped24 = stepBackwardByInterval(candidates, 24);
    if (standard24.length >= 2 && standard24.length >= stepped24.length) return standard24;
    if (synoptic24.length >= 2 && synoptic24.length >= stepped24.length) return synoptic24;
    if (stepped24.length >= 2) return stepped24;
    if (standard24.length >= 2) return standard24;
    if (synoptic24.length >= 2) return synoptic24;
    if (stepped24.length > 0) return stepped24;
    if (standard24.length > 0) return standard24;
    if (synoptic24.length > 0) return synoptic24;
  }

  const stepped = stepBackwardByInterval(candidates, stepNum);
  return stepped.length > 0 ? stepped : [...files];
}
