<script>
  import { onMount } from "svelte";
  import { ui } from "../lib/stores/ui.svelte.js";
  import { app } from "../lib/stores/app.svelte.js";
  import { fetchStatus } from "../api/catalogApi.js";
  import {
    getOrCreateTimeline,
    timelinesByWindow,
    playback,
  } from "../lib/stores/timeline.svelte.js";
  import {
    formatLeadTime,
    formatObsTimestamp,
    formatForecastInitTime,
    formatForecastValidTime,
  } from "../utils/formatters.js";
  import { getWindowById } from "../lib/stores/tabs.svelte.js";
  import { getLayersForWindow } from "../lib/stores/layers.svelte.js";
  import { formatStepLabel, isSatelliteGroup } from "../lib/stores/timelineMath.js";
  import { cursorProbeState } from "../lib/stores/cursorProbe.svelte.js";
  import { reapplyLightingCompensation } from "../services/lightingController.js";
  import { t, getGlobalLocale } from "../lib/stores/i18n.svelte.js";

  let { winId = "default", onTimeChange = null, onToggleLighting = null } = $props();

  let activeWin = $derived(winId ? getWindowById(winId) : null);
  let winLayers = $derived(winId ? getLayersForWindow(winId) : []);
  let hasWeatherLayers = $derived(
    Array.isArray(winLayers) && winLayers.some((l) => l && l.type !== "pmtiles" && !String(l.id || "").startsWith("layer-pmtiles"))
  );
  let showTimelineInfo = $derived(
    Boolean(ui.timelineVisible && !ui.configOpen && (activeWin?.activeGroup || hasWeatherLayers))
  );

  let isSatellite = $derived.by(() => {
    if (!activeWin) return false;
    if (isSatelliteGroup(activeWin.activeGroup)) return true;
    if (activeWin.model === "SATELLITE") return true;
    return Array.isArray(winLayers) && winLayers.some((l) =>
      l?.model === "SATELLITE" ||
      l?.type === "image" ||
      /SATELLITE|FY4|FY-4|FY2|FY-2/i.test(String(l?.path || l?.element || l?.id || ""))
    );
  });

  $effect(() => {
    if (winId && !timelinesByWindow[winId]) {
      getOrCreateTimeline(winId);
    }
  });

  let timeline = $derived(
    (winId && timelinesByWindow[winId]) || {
      currentMode: "nwp",
      discretePeriods: [],
      currentPeriodIdx: 0,
      obsFiles: [],
      currentObsIdx: 0,
      forecastCycles: [],
      currentInitCycle: "",
      periodStepSeq: 0,
    }
  );

  let isObs = $derived(timeline.currentMode === "obs");
  let periods = $derived(timeline.discretePeriods || []);
  let activePeriod = $derived(periods[timeline.currentPeriodIdx] ?? 0);
  let obsFiles = $derived(timeline.obsFiles || []);
  let activeObsFile = $derived(obsFiles[timeline.currentObsIdx] || "");
  let cycles = $derived(timeline.forecastCycles || []);
  let currentCycle = $derived(timeline.currentInitCycle || "");
  let stepLength = $derived(timeline.currentStepLength || (isObs ? 3 : 6));

  let statusText = $state("Connecting...");
  let statusState = $state("connecting"); // connected | warning | disconnected
  let displayStatusText = $derived.by(() => {
    if (statusState === "connecting") return t("status.connecting");
    if (statusText === "MOCK") return t("status.mock");
    if (statusText === "OFFLINE") return t("status.offline");
    return statusText;
  });
  let pollInterval = null;
  let abortController = null;

  async function checkStatus() {
    if (abortController) abortController.abort();
    abortController = new AbortController();
    try {
      const res = await fetchStatus(abortController.signal);
      if (res && res.status === "ok") {
        statusState = res.mock_mode ? "warning" : "connected";
        statusText = res.mock_mode
          ? "MOCK"
          : (res.cassandra_host
              ? `CASSANDRA ${res.cassandra_host}:${res.cassandra_port ?? 9042}`
              : `CASSANDRA :${res.cassandra_port ?? 9042}`);
        app.status = "connected";
        app.isMock = Boolean(res.mock_mode);
      } else {
        statusState = "disconnected";
        statusText = "OFFLINE";
        app.status = "warning";
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        statusState = "disconnected";
        statusText = "OFFLINE";
        app.status = "disconnected";
      }
    }
  }

  onMount(() => {
    checkStatus();
    pollInterval = setInterval(checkStatus, 15000);
    return () => {
      if (pollInterval) clearInterval(pollInterval);
      if (abortController) abortController.abort();
    };
  });

  function handleCycleChange(e) {
    const cycle = e.target.value;
    const tl = timelinesByWindow[winId] || getOrCreateTimeline(winId);
    tl.currentInitCycle = cycle;
    app.cycle = cycle;
    if (onTimeChange) {
      onTimeChange({
        cycle,
        period: activePeriod,
        winId,
        _seq: ++tl.periodStepSeq,
      });
    }
    e.target?.blur?.();
  }

  function toggleLayers() {
    ui.layersOpen = !ui.layersOpen;
  }

  function toggleLightingCompensation() {
    app.lightingCompensation = !app.lightingCompensation;
    if (typeof onToggleLighting === "function") {
      onToggleLighting(app.lightingCompensation);
    } else {
      reapplyLightingCompensation();
    }
  }

  function toggleLoadMode() {
    app.overlayMode = !app.overlayMode;
  }

  function toggleAutoRefresh() {
    app.autoRefresh = !app.autoRefresh;
  }

  let isZh = $derived(getGlobalLocale() === "zh");
  let autoRefreshPaused = $derived(
    Boolean(app.autoRefresh && (playback.isPlaying || app.isPlaying || app.historyMode))
  );
  let autoRefreshTitle = $derived.by(() => {
    if (!app.autoRefresh) {
      return isZh
        ? "自动刷新 (1分钟)：关闭 — 点击开启，处于最新时次时自动静默更新"
        : "Auto-Refresh (1m): OFF — click to enable silent updates when at latest scan";
    }
    if (app.historyMode) {
      return isZh
        ? "自动刷新 (1分钟)：历史模式已暂停"
        : "Auto-Refresh (1m): Paused in History Mode";
    }
    if (playback.isPlaying || app.isPlaying) {
      return isZh
        ? "自动刷新 (1分钟)：播放中已暂停"
        : "Auto-Refresh (1m): Paused during playback";
    }
    return isZh
      ? "自动刷新 (1分钟)：开启 — 处于最新时次且有新数据时静默更新（保持步长与图层状态）"
      : "Auto-Refresh (1m): ON — silently reloads when newer data arrives at latest scan (preserves step & layer state)";
  });
</script>

<footer id="status-bar" class="status-bar statebar" aria-label="Status Bar">
  <!-- Left section: nav-status-indicator -->
  <div class="status-bar-left">
    <div id="nav-status-indicator" class="nav-status status-indicator" title="Backend Server Status: {displayStatusText}">
      <span
        class="status-dot"
        class:warning={statusState === "warning"}
        class:disconnected={statusState === "disconnected"}
      ></span>
      <span id="nav-status-text" class="status-text">{displayStatusText}</span>
    </div>
  </div>

  <!-- Lighting Compensation toggle button: placed immediately left of status-bar-center -->
  <div class="status-bar-lighting" class:hidden={!isSatellite || ui.configOpen} hidden={!isSatellite || ui.configOpen}>
    <button
      id="btn-toggle-lighting"
      type="button"
      class="btn-toggle-lighting"
      class:active={app.lightingCompensation}
      role="switch"
      aria-checked={app.lightingCompensation}
      aria-label="Toggle Solar Lighting Compensation"
      title={app.lightingCompensation
        ? t("status.lightingTitleOn")
        : t("status.lightingTitleOff")}
      onclick={toggleLightingCompensation}
    >
      <span class="lighting-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
          <path d="M8 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm0 1a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM8 0a.5.5 0 0 1 .5.5v2a.5.5 0 0 1-1 0v-2A.5.5 0 0 1 8 0zm0 13a.5.5 0 0 1 .5.5v2a.5.5 0 0 1-1 0v-2A.5.5 0 0 1 8 13zm8-5a.5.5 0 0 1-.5.5h-2a.5.5 0 0 1 0-1h2a.5.5 0 0 1 .5.5zM3 8a.5.5 0 0 1-.5.5h-2a.5.5 0 0 1 0-1h2A.5.5 0 0 1 3 8zm10.657-5.657a.5.5 0 0 1 0 .707l-1.414 1.415a.5.5 0 1 1-.707-.708l1.414-1.414a.5.5 0 0 1 .707 0zm-9.193 9.193a.5.5 0 0 1 0 .707L3.05 13.657a.5.5 0 0 1-.707-.707l1.414-1.414a.5.5 0 0 1 .707 0zm9.193 2.121a.5.5 0 0 1-.707 0l-1.414-1.414a.5.5 0 0 1 .707-.707l1.414 1.414a.5.5 0 0 1 0 .707zM4.464 4.465a.5.5 0 0 1-.707 0L2.343 3.05a.5.5 0 1 1 .707-.707l1.414 1.414a.5.5 0 0 1 0 .708z"/>
        </svg>
      </span>
      <span class="lighting-label">{t("status.lighting")}</span>
      <span class="toggle-switch-ui" class:on={app.lightingCompensation} aria-hidden="true">
        <span class="toggle-thumb"></span>
      </span>
      <span class="toggle-state-pill" class:active={app.lightingCompensation}>
        {app.lightingCompensation ? "ON" : "OFF"}
      </span>
    </button>
  </div>

  <!-- Center section: timeline-info -->
  <div class="status-bar-center">
    <div
      class="timeline-info"
      class:hidden={!showTimelineInfo}
      hidden={!showTimelineInfo}
      aria-label="Timeline Status"
    >
      {#if app.historyMode && app.historyDate}
        <span id="status-history-badge" class="history-badge" title="History Mode Cutoff: {app.historyDate} 24:00">
          {t("status.historyBadge", { date: app.historyDate })}
        </span>
      {/if}
      <span class="mode-badge" class:obs-badge={isObs}>
        {isObs ? t("status.observation") : t("status.nwpForecast")}
      </span>

      {#if !isObs}
        <div class="init-time-control">
          <label for="sl-select-forecast-cycle" class="init-time-label">{t("status.init")}</label>
          <select
            id="sl-select-forecast-cycle"
            class="init-time-select"
            value={currentCycle}
            onchange={handleCycleChange}
            title={t("status.initTitle")}
          >
            {#if cycles.length === 0}
              <option value="">--</option>
            {/if}
            {#each cycles as cycle}
              <option value={cycle}>{formatForecastInitTime(cycle)}</option>
            {/each}
          </select>
        </div>
      {/if}

      <div id="sl-time-lead-wrapper">
        <span class="lead-prefix">{isObs ? t("status.obsTime") : t("status.forecastLead")}</span>
        <strong id="sl-time-lead-label">
          {isObs ? (activeObsFile ? formatObsTimestamp(activeObsFile) : "--") : formatLeadTime(activePeriod)}
        </strong>
      </div>

      <div id="sl-time-valid-label" class="valid-label">
        {#if isObs}
          {t("status.realTimeObs", { step: formatStepLabel(stepLength) })}
        {:else if currentCycle}
          {t("status.validStep", { valid: formatForecastValidTime(currentCycle, activePeriod), step: formatStepLabel(stepLength) })}
        {:else}
          --
        {/if}
      </div>
    </div>

    <!-- Item C: Live Coordinates & Value Probe -->
    <div id="status-cursor-probe" class="status-cursor-probe" title={t("status.cursorProbe")}>
      <span class="probe-icon" aria-hidden="true">📍</span>
      <span id="status-probe-coords" class="probe-coords">{cursorProbeState.formattedCoords}</span>
      {#if cursorProbeState.metValues}
        <span class="probe-divider">|</span>
        <span id="status-probe-values" class="probe-values">{cursorProbeState.metValues}</span>
      {/if}
    </div>

    <!-- Auto-Refresh toggle (1m silent check when at latest scan; paused during playback / History Mode) -->
    <button
      id="btn-toggle-auto-refresh"
      type="button"
      class="btn-toggle-auto-refresh"
      class:active={app.autoRefresh && !autoRefreshPaused}
      class:paused={autoRefreshPaused}
      class:hidden={ui.configOpen}
      hidden={ui.configOpen}
      role="switch"
      aria-checked={app.autoRefresh}
      aria-label="Toggle Auto-Refresh (1m)"
      data-auto-refresh={app.autoRefresh ? (autoRefreshPaused ? "paused" : "on") : "off"}
      title={autoRefreshTitle}
      onclick={toggleAutoRefresh}
    >
      <span class="auto-refresh-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
          <path d="M8 3a5 5 0 1 0 4.546 2.914.5.5 0 0 1 .908-.417A6 6 0 1 1 8 2v1z"/>
          <path d="M8 4.466V.534a.25.25 0 0 1 .41-.192l2.36 1.966c.12.1.12.284 0 .384L8.41 4.658A.25.25 0 0 1 8 4.466z"/>
        </svg>
      </span>
      <span class="auto-refresh-label">{isZh ? "自动刷新" : "Auto"}</span>
      <span class="toggle-switch-ui" class:on={app.autoRefresh && !autoRefreshPaused} class:paused={autoRefreshPaused} aria-hidden="true">
        <span class="toggle-thumb"></span>
      </span>
      <span class="toggle-state-pill" class:active={app.autoRefresh && !autoRefreshPaused} class:paused={autoRefreshPaused}>
        {#if !app.autoRefresh}
          OFF
        {:else if autoRefreshPaused}
          {isZh ? "暂停" : "PAUSED"}
        {:else}
          1m
        {/if}
      </span>
    </button>
  </div>

  <!-- Right section: load mode toggle + btn-toggle-layers with toggle switch UI -->
  <div class="status-bar-right">
    <!-- Dataset Layer Load Mode toggle: Replace (default) vs Overlay -->
    <button
      id="btn-toggle-load-mode"
      type="button"
      class="btn-toggle-load-mode"
      class:active={app.overlayMode}
      class:hidden={ui.configOpen}
      hidden={ui.configOpen}
      role="switch"
      aria-checked={app.overlayMode}
      aria-label="Toggle Dataset Load Mode (Replace / Overlay)"
      data-load-mode={app.overlayMode ? "overlay" : "replace"}
      title={app.overlayMode
        ? t("status.loadModeTitleOverlay")
        : t("status.loadModeTitleReplace")}
      onclick={toggleLoadMode}
    >
      <span class="load-mode-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
          {#if app.overlayMode}
            <path d="M2 2h7v7H2V2zm1 1v5h5V3H3zm4 4h7v7H7V7zm1 1v5h5V8H8z"/>
          {:else}
            <path d="M2 3.5A1.5 1.5 0 0 1 3.5 2h9A1.5 1.5 0 0 1 14 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-9zM3.5 3a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5h-9z"/>
          {/if}
        </svg>
      </span>
      <span class="load-mode-label">{t("status.loadMode")}</span>
      <span class="toggle-switch-ui" class:on={app.overlayMode} aria-hidden="true">
        <span class="toggle-thumb"></span>
      </span>
      <span class="toggle-state-pill" class:active={app.overlayMode}>
        {app.overlayMode ? t("status.loadModeOverlay") : t("status.loadModeReplace")}
      </span>
    </button>

    <button
      id="btn-toggle-layers"
      type="button"
      class="btn-toggle-layers"
      class:active={ui.layersOpen}
      role="switch"
      aria-checked={ui.layersOpen}
      aria-label="Toggle Layers Panel"
      title={t("status.layersTitle")}
      onclick={toggleLayers}
    >
      <span class="layers-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
          <path d="m8 1.5 6 3-6 3-6-3 6-3zm0 5.25L13.5 4 14 4.25v2.5L8 10 2 6.75v-2.5L2.5 4 8 6.75zM2 9.25 2.5 9 8 11.75 13.5 9l.5.25v2.5L8 15l-6-3.25v-2.5z"/>
        </svg>
      </span>
      <span class="layers-label">{t("status.layers")}</span>
      <span class="toggle-switch-ui" class:on={ui.layersOpen} aria-hidden="true">
        <span class="toggle-thumb"></span>
      </span>
      <span class="toggle-state-pill" class:active={ui.layersOpen}>{ui.layersOpen ? "ON" : "OFF"}</span>
    </button>
  </div>
</footer>

<style>
  .status-bar {
    height: 32px;
    min-height: 32px;
    background: var(--bg-footer, #0d1117);
    border-top: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    gap: 12px;
    font-size: 11px;
    color: var(--text-secondary, #8b949e);
    z-index: 1000;
    flex-shrink: 0;
    user-select: none;
    box-sizing: border-box;
  }

  .status-bar-left,
  .status-bar-lighting,
  .status-bar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .status-bar-lighting {
    margin-right: 4px;
  }

  .status-bar-center {
    display: flex;
    align-items: center;
    min-width: 0;
    flex: 1;
    justify-content: center;
  }

  .btn-toggle-lighting {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--bg-card, #21262d);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .btn-toggle-lighting:hover {
    background: var(--bg-hover, #30363d);
    border-color: rgba(210, 153, 34, 0.4);
  }

  .btn-toggle-lighting.active {
    background: rgba(210, 153, 34, 0.16);
    border-color: rgba(210, 153, 34, 0.55);
    color: #e3b341;
  }

  .btn-toggle-lighting.active .toggle-state-pill.active {
    background: rgba(210, 153, 34, 0.25);
    color: #e3b341;
  }

  .btn-toggle-lighting.active .toggle-switch-ui.on {
    background: #d29922;
  }

  .lighting-icon {
    display: inline-flex;
    align-items: center;
    color: inherit;
  }

  .lighting-label {
    font-weight: 600;
  }

  .btn-toggle-load-mode {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--bg-card, #21262d);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
    transition: all 0.15s ease;
  }

  .btn-toggle-load-mode:hover {
    background: var(--bg-hover, #30363d);
    border-color: rgba(46, 160, 67, 0.45);
  }

  .btn-toggle-load-mode.active {
    background: rgba(46, 160, 67, 0.16);
    border-color: rgba(46, 160, 67, 0.55);
    color: #56d364;
  }

  .btn-toggle-load-mode.hidden {
    display: none !important;
  }

  .load-mode-icon {
    display: inline-flex;
    align-items: center;
    color: inherit;
  }

  .load-mode-label {
    font-weight: 600;
  }

  .btn-toggle-auto-refresh {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    margin-left: 10px;
    border-radius: 4px;
    background: var(--bg-card, #21262d);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
    transition: all 0.15s ease;
  }

  .btn-toggle-auto-refresh:hover {
    background: var(--bg-hover, #30363d);
    border-color: rgba(46, 160, 67, 0.45);
  }

  .btn-toggle-auto-refresh.active {
    background: rgba(46, 160, 67, 0.16);
    border-color: rgba(46, 160, 67, 0.55);
    color: #56d364;
  }

  .btn-toggle-auto-refresh.paused {
    background: rgba(210, 153, 34, 0.14);
    border-color: rgba(210, 153, 34, 0.5);
    color: #e3b341;
  }

  .btn-toggle-auto-refresh.hidden {
    display: none !important;
  }

  .auto-refresh-icon {
    display: inline-flex;
    align-items: center;
    color: inherit;
  }

  .auto-refresh-label {
    font-weight: 600;
  }

  .toggle-switch-ui.paused {
    background: #d29922;
  }

  .toggle-switch-ui.paused .toggle-thumb {
    transform: translateX(10px);
  }

  .toggle-state-pill.paused {
    background: rgba(210, 153, 34, 0.25);
    color: #e3b341;
  }

  .btn-toggle-layers {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--bg-card, #21262d);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .btn-toggle-layers:hover {
    background: var(--bg-hover, #30363d);
    border-color: var(--accent-blue, rgba(255, 255, 255, 0.2));
  }

  .btn-toggle-layers.active {
    background: rgba(56, 139, 253, 0.15);
    border-color: rgba(56, 139, 253, 0.5);
    color: #79c0ff;
  }

  .layers-icon {
    display: inline-flex;
    align-items: center;
    color: inherit;
  }

  .layers-label {
    font-weight: 600;
  }

  .toggle-switch-ui {
    position: relative;
    display: inline-block;
    width: 24px;
    height: 13px;
    background: var(--bg-hover, #30363d);
    border-radius: 7px;
    transition: background-color 0.2s ease;
  }

  .toggle-switch-ui.on {
    background: var(--accent-green, #238636);
  }

  .toggle-thumb {
    position: absolute;
    top: 1.5px;
    left: 2px;
    width: 10px;
    height: 10px;
    background: #ffffff;
    border-radius: 50%;
    transition: transform 0.2s ease;
  }

  .toggle-switch-ui.on .toggle-thumb {
    transform: translateX(10px);
  }

  .toggle-state-pill {
    font-size: 9.5px;
    font-weight: 700;
    padding: 1px 4px;
    border-radius: 3px;
    background: var(--bg-card, #30363d);
    color: var(--text-secondary, #8b949e);
    font-family: var(--font-mono, monospace);
  }

  .toggle-state-pill.active {
    background: rgba(35, 134, 54, 0.25);
    color: #3fb950;
  }

  .timeline-info {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    row-gap: 2px;
    column-gap: 12px;
    font-size: 11px;
    font-family: var(--font-mono, monospace);
    min-width: 0;
  }

  .timeline-info.hidden {
    display: none !important;
  }

  .status-bar-lighting.hidden {
    display: none !important;
  }

  .history-badge {
    padding: 1px 6px;
    border-radius: 3px;
    background: rgba(210, 153, 34, 0.2);
    border: 1px solid #d29922;
    color: #e3b341;
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.5px;
  }

  .mode-badge {
    padding: 1px 5px;
    border-radius: 3px;
    background: rgba(56, 139, 253, 0.18);
    border: 1px solid var(--accent-blue, #388bfd);
    color: #79c0ff;
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.3px;
  }

  .mode-badge.obs-badge {
    background: rgba(46, 160, 67, 0.18);
    border-color: #2ea043;
    color: #56d364;
  }

  .init-time-control {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .init-time-label {
    color: var(--text-secondary, #8b949e);
  }

  .init-time-select {
    background: var(--bg-card, #21262d);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 3px;
    color: var(--text-primary, #e6edf3);
    font-family: var(--font-mono, monospace);
    font-size: 11px;
    padding: 1px 4px;
    outline: none;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .init-time-select:hover,
  .init-time-select:focus {
    background: var(--bg-hover, #30363d);
    border-color: var(--accent-blue, #388bfd);
  }

  #sl-time-lead-wrapper {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .lead-prefix {
    color: var(--text-secondary, #8b949e);
  }

  #sl-time-lead-label {
    color: var(--text-primary, #e6edf3);
  }

  .valid-label {
    color: var(--text-secondary, #8b949e);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .status-indicator {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-family: var(--font-mono, monospace);
  }

  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent-green, #2ea043);
  }

  .status-dot.warning {
    background: var(--accent-orange, #d29922);
  }

  .status-dot.disconnected {
    background: var(--accent-red, #f85149);
  }

  .status-text {
    color: var(--text-secondary, #8b949e);
    font-size: 11px;
  }

  .status-cursor-probe {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 4px;
    font-family: var(--font-mono, monospace);
    font-size: 11px;
    color: var(--text-primary, #e6edf3);
    margin-left: 12px;
    white-space: nowrap;
  }

  .probe-icon {
    font-size: 11px;
    opacity: 0.8;
  }

  .probe-coords {
    color: var(--accent-blue, #58a6ff);
    font-weight: 600;
  }

  .probe-divider {
    color: var(--border-color, rgba(255, 255, 255, 0.2));
  }

  .probe-values {
    color: var(--accent-green, #2ea043);
    font-weight: 500;
  }
</style>
