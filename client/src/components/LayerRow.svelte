<script>
  import { isWindRelated, isUpperAirStationLayer, getStationDatasetType } from "../ui/layers/layerDefaults.js";
  import { buildLevelsFromInterval } from "../layers/contour/contourLevels.js";
  import { getPaletteCategory, listPaletteFiles } from "../utils/paletteLoader.js";
  import { COLORMAPS } from "../utils/colormaps.js";
  import { parseOffset, formatOffset, resolveLayerTime, parseTimestamp, getReferenceNowMs, isBasemapLayer } from "../utils/timeResolver.js";
  import StationFilter from "./StationFilter.svelte";
  import { localizeEntityName, getGlobalLocale, t } from "../lib/stores/i18n.svelte.js";

  let {
    layer,
    expanded = false,
    cursorTime = null,
    isFirst = false,
    isLast = false,
    onMoveUp = null,
    onMoveDown = null,
    onToggleExpanded = null,
    onToggleVisible = null,
    onRemove = null,
    onLayerAction = null,
  } = $props();

  function handleAction(action, payload = {}) {
    if (onLayerAction) {
      onLayerAction({ action, layer, ...payload });
    }
  }

  function handleConfigPatch(patch) {
    if (!layer.config) layer.config = {};
    layer.config = { ...layer.config, ...patch };
    handleAction("config", { value: patch });
  }

  function handleConfigChange(field, val) {
    handleConfigPatch({ [field]: val });
  }

  function handleNumberChange(field, event) {
    const value = Number(event.target.value);
    if (Number.isFinite(value)) handleConfigChange(field, value);
  }

  function handleIntervalChange(event) {
    const row = event.currentTarget.closest(".interval-editor");
    if (!row) return;
    const start = row.querySelector(".input-interval-start")?.value;
    const step = row.querySelector(".input-interval-step")?.value;
    const end = row.querySelector(".input-interval-end")?.value;
    if (start === "" || step === "" || end === "") {
      handleConfigPatch({ interval: null, levels: null });
      return;
    }
    const result = buildLevelsFromInterval(start, step, end);
    if (result.levels) {
      handleConfigPatch({ interval: { start: Number(start), step: Number(step), end: Number(end) }, levels: result.levels });
    }
  }

  function clearIntervalConfig(event) {
    const row = event.currentTarget.closest(".interval-editor");
    row?.querySelectorAll("input").forEach((input) => { input.value = ""; });
    handleConfigPatch({ interval: null, levels: null });
  }

  let isWind = $derived(isWindRelated(layer));
  let isUpperStation = $derived(isUpperAirStationLayer(layer));
  let stationType = $derived(getStationDatasetType(layer));
  let isContour = $derived(layer.type === "contour");
  let paletteOptions = $state([]);
  let currentPaletteValue = $derived(
    layer.config?.palettePath
      ? (layer.config.palettePath.startsWith("/") ? layer.config.palettePath : `/${layer.config.palettePath}`)
      : ""
  );

  let resolvedStatus = $derived.by(() => {
    const cursor = cursorTime ||
      (layer.forecastCycle ? parseTimestamp({ cycle: layer.forecastCycle, period: layer.period ?? 0 }) : null) ||
      (layer.cycle ? parseTimestamp({ cycle: layer.cycle, period: layer.period ?? 0 }) : null) ||
      (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
      getReferenceNowMs();
    return resolveLayerTime(layer, cursor);
  });

  $effect(() => {
    if (!expanded || (!isContour && layer.type !== "wind")) return;
    const rawElem = layer.element || (isWind || layer.type === "wind" ? "WIND" : "");
    const elem = (rawElem || "").toUpperCase();
    const category = getPaletteCategory(elem);
    if (!category) {
      paletteOptions = [];
      return;
    }
    let active = true;
    listPaletteFiles(category, elem)
      .then((files) => {
        if (active) paletteOptions = Array.isArray(files) ? files.filter((file) => file.name?.endsWith(".xml")) : [];
      })
      .catch(() => {
        if (active) paletteOptions = [];
      });
    return () => { active = false; };
  });

  let currentLocale = $derived(getGlobalLocale());
  let activeSubtab = $state("");

  const SUBTAB_ZH_MAP = {
    style: "样式",
    interval: "间隔",
    time: "时间",
    elements: "要素",
    filter: "过滤",
    display: "显示",
    palette: "色标",
    station: "站点",
    curves: "曲线",
    point: "单点与时效",
    fields: "物理量",
    transect: "剖面线",
    features: "地理要素",
    basemap: "地图投影",
    general: "常规",
  };

  function getSubtabLabel(id, defaultLabel) {
    return currentLocale === "zh" ? (SUBTAB_ZH_MAP[id] || defaultLabel) : defaultLabel;
  }

  let subtabs = $derived.by(() => {
    switch (layer.type) {
      case "contour":
        return [
          { id: "style", label: "Style", icon: "🎨" },
          { id: "interval", label: "Interval", icon: "📊" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
      case "station":
        if (stationType === "tlogp") {
          return [
            { id: "elements", label: "Elements", icon: "📋" },
            { id: "time", label: "Time", icon: "⏱" },
          ];
        }
        return [
          { id: "elements", label: "Elements", icon: "📋" },
          { id: "filter", label: "Filter", icon: "🔍" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
      case "wind":
        return [
          { id: "display", label: "Display", icon: "💨" },
          { id: "palette", label: "Palette", icon: "🎨" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
      case "tlogp":
        return [
          { id: "station", label: "Station", icon: "📍" },
          { id: "curves", label: "Curves", icon: "📈" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
      case "timeheight":
        return [
          { id: "point", label: "Point & Time", icon: "📍" },
          { id: "fields", label: "Fields", icon: "📊" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
      case "lineheight":
        return [
          { id: "transect", label: "Transect", icon: "📏" },
          { id: "fields", label: "Fields", icon: "📊" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
      case "hovmoller":
        return [
          { id: "transect", label: "Transect", icon: "📏" },
          { id: "fields", label: "Fields", icon: "📊" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
      case "pmtiles":
        return [
          { id: "features", label: "Features", icon: "🗺️" },
          { id: "basemap", label: "Projection", icon: "🌐" },
        ];
      default:
        return [
          { id: "general", label: "General", icon: "⚙" },
          { id: "time", label: "Time", icon: "⏱" },
        ];
    }
  });

  $effect(() => {
    const loc = currentLocale;
    const sel = typeof document !== "undefined" ? document.getElementById(`sel-basemap-proj-${layer.id}`) : null;
    if (sel && sel.options) {
      for (const opt of sel.options) {
        if (opt.value === "mercator") opt.text = loc === "zh" ? "🗺️ 墨卡托 (2D)" : "🗺️ Mercator (2D)";
        else if (opt.value === "globe") opt.text = loc === "zh" ? "🌍 三维地球 (3D)" : "🌍 Globe (3D)";
        else if (opt.value === "vertical-perspective") opt.text = loc === "zh" ? "🪐 垂直透视 (3D)" : "🪐 Perspective (3D)";
      }
    }
  });

  let currentSubtab = $derived(
    subtabs.some((t) => t.id === activeSubtab) ? activeSubtab : (subtabs[0]?.id || "style")
  );

  $effect(() => {
    if (activeSubtab && !subtabs.some((t) => t.id === activeSubtab)) {
      activeSubtab = "";
    }
  });
</script>

<div class="layer-item" data-layer-id={layer.id}>
  <div
    class="layer-row"
    class:layer-hidden={!layer.visible}
    role="button"
    tabindex="0"
    onclick={(e) => {
      // If click target wasn't an action button, toggle expanded
      if (!e.target.closest("button") && !e.target.closest("input") && !e.target.closest("select")) {
        if (onToggleExpanded) onToggleExpanded();
      }
    }}
    onkeydown={(e) => {
      if (e.key === "Enter" || e.key === " ") {
        if (!e.target.closest("button") && !e.target.closest("input") && !e.target.closest("select")) {
          if (onToggleExpanded) onToggleExpanded();
        }
      }
    }}
  >
    <button
      type="button"
      class="btn-vis"
      class:active={layer.visible}
      title={layer.visible ? "Hide Layer" : "Show Layer"}
      aria-label={layer.visible ? "Hide Layer" : "Show Layer"}
      onclick={(e) => {
        e.stopPropagation();
        if (onToggleVisible) onToggleVisible();
      }}
    >
      {layer.visible ? "👁" : "🚫"}
    </button>

    {#if layer.color}
      <span class="layer-color-dot" style:background-color={layer.color}></span>
    {/if}

    <span class="layer-name" title={localizeEntityName(layer, currentLocale)}>{localizeEntityName(layer, currentLocale)}</span>

    {#if layer.status === "missing"}
      <span
        class="layer-row-time-chip status-missing"
        title={currentLocale === "zh" ? "当前时间暂无数据（或超出24小时有效窗口）" : "No data available for this time (or >24h gap)"}
      >
        <span class="chip-status-dot" style="color: var(--text-secondary, #8b949e);">⊘</span>
        <span class="chip-time">{currentLocale === "zh" ? "暂无数据" : "No Data"}</span>
      </span>
    {:else if !isBasemapLayer(layer) && resolvedStatus && resolvedStatus.actualTimeZ && resolvedStatus.actualTimeZ !== "--:--Z"}
      <span
        class="layer-row-time-chip"
        class:status-desync={resolvedStatus.isDesync}
        class:status-soft-stale={resolvedStatus.status === "soft-stale"}
        class:status-hard-stale={resolvedStatus.isHardStale}
        title="{resolvedStatus.statusText}: {resolvedStatus.actualTimeZ} ({resolvedStatus.ageStr})"
      >
        <span class="chip-status-dot" style:color={resolvedStatus.status === "desync" ? "#58a6ff" : (resolvedStatus.status === "soft-stale" ? "#d29922" : (resolvedStatus.isHardStale ? "#f85149" : "#3fb950"))}>
          {resolvedStatus.statusIcon}
        </span>
        <span class="chip-time">{resolvedStatus.actualTimeZ}</span>
        {#if resolvedStatus.ageStr && resolvedStatus.ageStr !== "±0m"}
          <span class="chip-age">{resolvedStatus.ageStr}</span>
        {/if}
      </span>
    {/if}



    <button
      type="button"
      class="btn-config"
      class:open={expanded}
      title={t("layers.expand")}
      aria-label={t("layers.expand")}
      onclick={(e) => {
        e.stopPropagation();
        if (onToggleExpanded) onToggleExpanded();
      }}
    >
      ⚙
    </button>

    {#if layer.removable}
      <button
        type="button"
        class="btn-remove"
        title="Remove Layer"
        aria-label="Remove Layer"
        onclick={(e) => {
          e.stopPropagation();
          if (onRemove) onRemove();
        }}
      >
        ✕
      </button>
    {/if}
  </div>

  {#if expanded}
    <div class="layer-config" data-layer-id={layer.id}>
      <div class="config-subtabs-nav" role="tablist">
        {#each subtabs as tab}
          <button
            type="button"
            role="tab"
            class="config-subtab-btn"
            class:active={currentSubtab === tab.id}
            aria-selected={currentSubtab === tab.id}
            onclick={() => (activeSubtab = tab.id)}
          >
            {#if tab.icon}<span class="subtab-icon">{tab.icon}</span>{/if}
            <span class="subtab-title">{getSubtabLabel(tab.id, tab.label)}</span>
            {#if tab.id === "time" && resolvedStatus?.isDesync}
              <span class="subtab-dot dot-blue" title="Desynced">●</span>
            {:else if tab.id === "time" && resolvedStatus?.isHardStale}
              <span class="subtab-dot dot-red" title="Stale">●</span>
            {:else if tab.id === "time" && resolvedStatus?.status === "soft-stale"}
              <span class="subtab-dot dot-amber" title="Soft-stale">●</span>
            {/if}
          </button>
        {/each}
      </div>

      {#if layer.type === "contour"}
        <div class="config-subtab-pane" class:active={currentSubtab === "style"} role="tabpanel">
          <div class="config-row">
            <label>
              <input
                type="checkbox"
                class="chk-show-line"
                checked={layer.config?.showLine !== false}
                onchange={(e) => handleConfigChange("showLine", e.target.checked)}
              />
              <span>{t("layers.contourLines")}</span>
            </label>
            <label>
              <input
                type="checkbox"
                class="chk-show-fill"
                checked={Boolean(layer.config?.showFill)}
                onchange={(e) => handleConfigChange("showFill", e.target.checked)}
              />
              <span>{t("layers.colorFill")}</span>
            </label>
          </div>

          <div class="config-row">
            <label>
              <input
                type="checkbox"
                class="chk-show-raster"
                checked={Boolean(layer.config?.showRaster)}
                onchange={(e) => handleConfigChange("showRaster", e.target.checked)}
              />
              <span>{t("layers.rasterShading")}</span>
            </label>
            <label>
              <input
                type="checkbox"
                class="chk-show-labels"
                checked={layer.config?.showLabels !== false}
                onchange={(e) => handleConfigChange("showLabels", e.target.checked)}
              />
              <span>{t("layers.labels")}</span>
            </label>
          </div>

          <div class="config-row">
            <span>{t("layers.opacity")}</span>
            <input
              type="range"
              class="slider-fill-opacity"
              min="10"
              max="100"
              value={Math.round((layer.config?.opacity ?? 0.75) * 100)}
              oninput={(e) => handleConfigChange("opacity", parseInt(e.target.value, 10) / 100)}
            />
            <span class="opacity-label">{Math.round((layer.config?.opacity ?? 0.75) * 100)}%</span>
          </div>

          <div class="config-row config-row-wrap">
            <label class="inline-control">
              <span>{t("layers.lineColor")}</span>
              <input
                type="color"
                class="color-picker-line"
                value={layer.config?.lineColor || layer.color || "#58a6ff"}
                onchange={(e) => handleConfigChange("lineColor", e.target.value)}
              />
            </label>
            <label class="inline-control">
              <span>{t("layers.width")}</span>
              <input type="number" min="0.5" max="10" step="0.5" value={layer.config?.lineWidth ?? 2} onchange={(e) => handleNumberChange("lineWidth", e)} />
            </label>
            <label class="inline-control">
              <span>{t("layers.label")}</span>
              <input type="number" min="9" max="24" step="1" value={layer.config?.labelSize ?? 13} onchange={(e) => handleNumberChange("labelSize", e)} />
            </label>
          </div>

          <div class="config-row config-row-wrap">
            <label class="inline-control wide-control">
              <span>{t("layers.boldValues")}</span>
              <input
                type="text"
                value={(layer.config?.boldValues || []).join(", ")}
                placeholder="e.g. 5880, 1010"
                onchange={(e) => handleConfigChange("boldValues", e.target.value.split(",").map((value) => Number(value.trim())).filter(Number.isFinite))}
              />
            </label>
            <label class="inline-control">
              <span>{t("layers.boldPx")}</span>
              <input type="number" min="1" max="12" step="0.5" value={layer.config?.boldLineWidth ?? 4} onchange={(e) => handleNumberChange("boldLineWidth", e)} />
            </label>
          </div>

          <div class="config-row">
            <label>
              <input type="checkbox" checked={layer.config?.smooth !== false} onchange={(e) => handleConfigChange("smooth", e.target.checked)} />
              <span>{t("layers.smoothLines")}</span>
            </label>
          </div>

          {#if isWind}
            <div class="config-row">
              <label><input type="checkbox" checked={layer.config?.showWind !== false} onchange={(e) => handleConfigChange("showWind", e.target.checked)} /> {t("layers.windStreamlines")}</label>
              <label><input type="checkbox" checked={Boolean(layer.config?.showBarbs)} onchange={(e) => handleConfigChange("showBarbs", e.target.checked)} /> {t("layers.windBarbs")}</label>
            </div>
          {/if}
        </div>

        <div class="config-subtab-pane" class:active={currentSubtab === "interval"} role="tabpanel">
          <div class="config-row config-row-wrap interval-editor">
            <span>{t("layers.interval")}</span>
            <input class="input-interval-start" type="number" step="any" placeholder={t("layers.start")} value={layer.config?.interval?.start ?? ""} onchange={handleIntervalChange} />
            <input class="input-interval-step" type="number" step="any" placeholder={t("layers.step")} value={layer.config?.interval?.step ?? ""} onchange={handleIntervalChange} />
            <input class="input-interval-end" type="number" step="any" placeholder={t("layers.end")} value={layer.config?.interval?.end ?? ""} onchange={handleIntervalChange} />
            <button type="button" class="btn-inline" onclick={clearIntervalConfig}>{t("layers.auto")}</button>
          </div>

          <div class="config-row palette-row">
            <label for="sel-palette-{layer.id}">{t("layers.palette")}</label>
            <select id="sel-palette-{layer.id}" class="sel-palette" value={currentPaletteValue} onchange={(e) => handleConfigChange("palettePath", e.target.value || null)}>
              <option value="">{t("layers.builtinDefault")}</option>
              {#each paletteOptions as palette}
                <option value={palette.path}>{palette.name.replace(/\.xml$/i, "")}</option>
              {/each}
            </select>
          </div>
        </div>
      {:else if layer.type === "station"}
        <div class="config-subtab-pane" class:active={currentSubtab === "elements"} role="tabpanel">
          {#if !stationType || stationType === "standard" || stationType === "upper_air"}
            <div class="config-row">
              <label for="chk-show-temp-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-temp-{layer.id}"
                  class="chk-show-temp"
                  class:lbl-temp={true}
                  checked={layer.config?.showTemp !== false}
                  onchange={(e) => handleConfigChange("showTemp", e.target.checked)}
                />
                <span class="lbl-temp">{t("layers.temperature")}</span>
              </label>
              <label for="chk-show-dewpoint-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-dewpoint-{layer.id}"
                  class="chk-show-dewpoint"
                  class:lbl-dew={true}
                  checked={layer.config?.showDewpoint !== false}
                  onchange={(e) => handleConfigChange("showDewpoint", e.target.checked)}
                />
                <span class="lbl-dew">{t("layers.dewPoint")}</span>
              </label>
            </div>

            <div class="config-row">
              <label for="chk-show-wind-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-wind-{layer.id}"
                  class="chk-show-wind"
                  class:lbl-wind={true}
                  checked={layer.config?.showWind !== false}
                  onchange={(e) => handleConfigChange("showWind", e.target.checked)}
                />
                <span class="lbl-wind">{t("layers.windBarbs")}</span>
              </label>
              <label for="chk-show-pressure-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-pressure-{layer.id}"
                  class="chk-show-pressure"
                  class:lbl-press={true}
                  checked={isUpperStation ? layer.config?.showPressure !== false : Boolean(layer.config?.showPressure)}
                  onchange={(e) => handleConfigChange("showPressure", e.target.checked)}
                />
                <span class="lbl-press">
                  {#if currentLocale === "zh"}
                    {isUpperStation ? t("layers.height") : t("layers.pressure")}
                  {:else}
                    {isUpperStation ? "Height" : "Pressure"}
                  {/if}
                </span>
              </label>
            </div>

            <div class="config-row config-row-wrap">
              <label for="chk-show-dtd-{layer.id}"><input type="checkbox" id="chk-show-dtd-{layer.id}" class="chk-show-dtd" class:lbl-dtd={true} checked={Boolean(layer.config?.showDTD)} onchange={(e) => handleConfigChange("showDTD", e.target.checked)} /> <span class="lbl-dtd">{currentLocale === "zh" ? t("layers.dtd") : "T−Td"}</span></label>
              {#if !isUpperStation}
                <label for="chk-show-cloud-{layer.id}"><input type="checkbox" id="chk-show-cloud-{layer.id}" class="chk-show-cloud" class:lbl-cloud={true} checked={Boolean(layer.config?.showCloud)} onchange={(e) => handleConfigChange("showCloud", e.target.checked)} /> <span class="lbl-cloud">{t("layers.cloud")}</span></label>
                <label for="chk-show-weather-{layer.id}"><input type="checkbox" id="chk-show-weather-{layer.id}" class="chk-show-weather" class:lbl-weather={true} checked={Boolean(layer.config?.showWeather)} onchange={(e) => handleConfigChange("showWeather", e.target.checked)} /> <span class="lbl-weather">{t("layers.weather")}</span></label>
                <label for="chk-show-vis-{layer.id}"><input type="checkbox" id="chk-show-vis-{layer.id}" class="chk-show-vis" class:lbl-vis={true} checked={Boolean(layer.config?.showVisibility)} onchange={(e) => handleConfigChange("showVisibility", e.target.checked)} /> <span class="lbl-vis">{t("layers.visibility")}</span></label>
                <label for="chk-show-rain6-{layer.id}"><input type="checkbox" id="chk-show-rain6-{layer.id}" class="chk-show-rain6" class:lbl-rain6={true} checked={Boolean(layer.config?.showRain6)} onchange={(e) => handleConfigChange("showRain6", e.target.checked)} /> <span class="lbl-rain6">{t("layers.rain6")}</span></label>
              {/if}
              <label for="chk-show-streamlines-{layer.id}"><input type="checkbox" id="chk-show-streamlines-{layer.id}" class="chk-show-streamlines" class:lbl-streamlines={true} checked={Boolean(layer.config?.showStreamlines)} onchange={(e) => handleConfigChange("showStreamlines", e.target.checked)} /> <span>{t("layers.streamlines")}</span></label>
            </div>
          {:else if stationType === "snow_depth"}
            <div class="config-row">
              <label for="chk-show-snow-depth-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-snow-depth-{layer.id}"
                  class="chk-show-snow-depth"
                  class:lbl-snow-depth={true}
                  checked={layer.config?.showSnowDepth !== false}
                  onchange={(e) => handleConfigChange("showSnowDepth", e.target.checked)}
                />
                <span class="lbl-snow-depth">{t("layers.snowDepth")}</span>
              </label>
            </div>
          {:else if stationType === "pres_change_3h"}
            <div class="config-row">
              <label for="chk-show-press-change-3h-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-press-change-3h-{layer.id}"
                  class="chk-show-press-change chk-show-press-diff-3h"
                  class:lbl-press={true}
                  checked={layer.config?.showPressDiff3h !== false && layer.config?.showPressureChange !== false && layer.config?.showTendency !== false}
                  onchange={(e) => {
                    handleConfigPatch({ showPressDiff3h: e.target.checked, showPressureChange: e.target.checked, showTendency: e.target.checked });
                  }}
                />
                <span class="lbl-press">{t("layers.pressChange3h")}</span>
              </label>
            </div>
          {:else if stationType === "pres_change_24h"}
            <div class="config-row">
              <label for="chk-show-press-change-24h-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-press-change-24h-{layer.id}"
                  class="chk-show-press-change chk-show-press-diff-24h"
                  class:lbl-press={true}
                  checked={layer.config?.showPressDiff24h !== false && layer.config?.showPressureChange !== false && layer.config?.showTendency !== false}
                  onchange={(e) => {
                    handleConfigPatch({ showPressDiff24h: e.target.checked, showPressureChange: e.target.checked, showTendency: e.target.checked });
                  }}
                />
                <span class="lbl-press">{t("layers.pressChange24h")}</span>
              </label>
            </div>
          {:else if stationType === "visibility"}
            <div class="config-row">
              <label for="chk-show-vis-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-vis-{layer.id}"
                  class="chk-show-vis"
                  class:lbl-vis={true}
                  checked={layer.config?.showVisibility !== false}
                  onchange={(e) => handleConfigChange("showVisibility", e.target.checked)}
                />
                <span class="lbl-vis">{t("layers.visibility")}</span>
              </label>
            </div>
          {:else if stationType === "amv"}
            <div class="config-row">
              <label for="chk-show-wind-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-wind-{layer.id}"
                  class="chk-show-wind"
                  class:lbl-wind={true}
                  checked={layer.config?.showWind !== false}
                  onchange={(e) => handleConfigChange("showWind", e.target.checked)}
                />
                <span class="lbl-wind">{t("layers.windBarbs")}</span>
              </label>
              <label for="chk-show-streamlines-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-streamlines-{layer.id}"
                  class="chk-show-streamlines"
                  class:lbl-streamlines={true}
                  checked={Boolean(layer.config?.showStreamlines)}
                  onchange={(e) => handleConfigChange("showStreamlines", e.target.checked)}
                />
                <span>{t("layers.streamlines")}</span>
              </label>
            </div>
          {:else if stationType === "tlogp"}
            <div class="config-row">
              <label for="chk-show-station-id-{layer.id}">
                <input
                  type="checkbox"
                  id="chk-show-station-id-{layer.id}"
                  class="chk-show-station-id"
                  checked={layer.config?.showStationId !== false}
                  onchange={(e) => handleConfigChange("showStationId", e.target.checked)}
                />
                <span class="lbl-station-id">{currentLocale === "zh" ? t("layers.stationId") : "Station ID"}</span>
              </label>
            </div>
          {/if}

          <div class="config-row station-scale-row">
            <label for="slider-plot-scale-{layer.id}">{currentLocale === "zh" ? "填图缩放" : "Plot Scale"}</label>
            <input
              type="range"
              id="slider-plot-scale-{layer.id}"
              class="slider-plot-scale"
              min="70"
              max="160"
              step="5"
              value={Math.round((layer.config?.plotScale ?? 1.0) * 100)}
              oninput={(e) => handleConfigChange("plotScale", parseInt(e.target.value, 10) / 100)}
            />
            <button
              type="button"
              class="btn-plot-scale-val"
              title={currentLocale === "zh" ? "点击重置为 1.0x" : "Click to reset to 1.0x"}
              onclick={() => handleConfigChange("plotScale", 1.0)}
            >{(layer.config?.plotScale ?? 1.0).toFixed(2)}x</button>
          </div>

          {#if stationType !== "tlogp" && layer.element !== "TLOGP" && !(layer.path && layer.path.includes("TLOGP")) && !(layer.id && layer.id.includes("tlogp"))}
            <div class="config-row wind-contour-row">
              <label for="sel-station-contour-{layer.id}">{t("layers.addContour")}</label>
              <select id="sel-station-contour-{layer.id}" class="sel-contour-element" bind:value={layer._contourElement}>
                {#if isUpperStation}
                  <option value="HGT">Geopotential Height (HGT)</option>
                  <option value="TMP">Temperature (TMP)</option>
                  <option value="TD">Dew Point (TD)</option>
                  <option value="DTD">Dew-Pt Depression (DTD)</option>
                  <option value="WIND">Wind Speed (WIND)</option>
                  <option value="VOR">Relative Vorticity (VOR)</option>
                  <option value="DIV">Divergence (DIV)</option>
                {:else}
                  {#if stationType === "snow_depth"}
                    <option value="SNOW_DEPTH">Snow Depth (SNOW_DEPTH)</option>
                  {:else if stationType === "pres_change_3h"}
                    <option value="PRES_CHANGE_3H">3h Pressure Change (PRES_CHANGE_3H)</option>
                  {:else if stationType === "pres_change_24h"}
                    <option value="PRES_CHANGE_24H">24h Pressure Change (PRES_CHANGE_24H)</option>
                  {:else if stationType === "visibility"}
                    <option value="VIS">Visibility (VIS)</option>
                  {:else if stationType === "amv"}
                    <option value="WIND">Wind Speed (WIND)</option>
                    <option value="VOR">Relative Vorticity (VOR)</option>
                    <option value="DIV">Divergence (DIV)</option>
                  {:else}
                    <option value="SLP">Sea Level Pressure (SLP)</option>
                    <option value="TMP">Temperature (TMP)</option>
                    <option value="TD">Dew Point (TD)</option>
                    <option value="DTD">Dew-Pt Depression (DTD)</option>
                    <option value="VIS">Visibility (VIS)</option>
                    <option value="RAIN6">6h Precipitation (RAIN6)</option>
                    <option value="WIND">Wind Speed (WIND)</option>
                    <option value="VOR">Relative Vorticity (VOR)</option>
                    <option value="DIV">Divergence (DIV)</option>
                  {/if}
                {/if}
              </select>
              <button
                type="button"
                class="btn-inline"
                onclick={() => {
                  const defaultElement =
                    stationType === "snow_depth"
                      ? "SNOW_DEPTH"
                      : stationType === "pres_change_3h"
                        ? "PRES_CHANGE_3H"
                        : stationType === "pres_change_24h"
                          ? "PRES_CHANGE_24H"
                          : stationType === "visibility"
                            ? "VIS"
                            : stationType === "amv"
                              ? "WIND"
                              : isUpperStation
                                ? "HGT"
                                : "SLP";
                  handleAction("addContour", { value: layer._contourElement || defaultElement });
                }}
              >
                {t("layers.add")}
              </button>
            </div>
          {/if}
        </div>

        {#if stationType !== "tlogp"}
          <div class="config-subtab-pane" class:active={currentSubtab === "filter"} role="tabpanel">
            <StationFilter
              {layer}
              onFilterChange={(filterData) => handleConfigPatch(filterData)}
            />
          </div>
        {/if}
      {:else if layer.type === "wind"}
        <div class="config-subtab-pane" class:active={currentSubtab === "display"} role="tabpanel">
          <div class="config-row">
            <label>
              <input
                type="checkbox"
                class="chk-show-wind"
                checked={layer.config?.showWind !== false}
                onchange={(e) => handleConfigChange("showWind", e.target.checked)}
              />
              <span>{currentLocale === "zh" ? t("layers.windStreamlines") : "Wind Streamlines"}</span>
            </label>
            <label>
              <input
                type="checkbox"
                class="chk-show-barbs"
                checked={Boolean(layer.config?.showBarbs)}
                onchange={(e) => handleConfigChange("showBarbs", e.target.checked)}
              />
              <span>{currentLocale === "zh" ? t("layers.windBarbs") : "Wind Barbs"}</span>
            </label>
          </div>
          <div class="config-row">
            <label>
              <input type="checkbox" class="chk-show-raster" checked={Boolean(layer.config?.showRaster)} onchange={(e) => handleConfigChange("showRaster", e.target.checked)} />
              <span>{currentLocale === "zh" ? t("layers.windRaster") : "Wind Magnitude Raster"}</span>
            </label>
          </div>
          <div class="config-row wind-contour-row">
            <label for="sel-wind-contour-{layer.id}">{currentLocale === "zh" ? t("layers.addContour") : "Add Contour Layer"}</label>
            <select id="sel-wind-contour-{layer.id}" class="sel-contour-element" bind:value={layer._contourElement}>
              <option value="VOR">Relative Vorticity (VOR)</option>
              <option value="DIV">Divergence (DIV)</option>
            </select>
            <button type="button" class="btn-inline" onclick={() => handleAction("addContour", { value: layer._contourElement || "VOR" })}>{t("layers.add")}</button>
          </div>
        </div>

        <div class="config-subtab-pane" class:active={currentSubtab === "palette"} role="tabpanel">
          <div class="config-row palette-row">
            <label for="sel-wind-palette-{layer.id}">{t("layers.palette")}</label>
            <select id="sel-wind-palette-{layer.id}" class="sel-palette" value={currentPaletteValue} onchange={(e) => handleConfigChange("palettePath", e.target.value || null)}>
              <option value="">{t("layers.builtinDefault")}</option>
              {#each paletteOptions as palette}
                <option value={palette.path}>{palette.name.replace(/\.xml$/i, "")}</option>
              {/each}
            </select>
          </div>
        </div>
      {:else if layer.type === "tlogp"}
        <div class="config-subtab-pane" class:active={currentSubtab === "station"} role="tabpanel">
          <div class="profile-section">
            <strong>📍 {t("layers.stationSelection")}</strong>
            <div class="profile-controls">
              <input class="input-tlogp-station" value={layer.config?.stationId || layer.stationId || "58362"} placeholder="5-digit station" onchange={(e) => handleConfigChange("stationId", e.target.value)} />
              <select class="sel-tlogp-quick-station" value={layer.config?.stationId || "58362"} onchange={(e) => handleConfigChange("stationId", e.target.value)}>
                <option value="58362">58362 Shanghai</option>
                <option value="54511">54511 Beijing</option>
                <option value="59287">59287 Guangzhou</option>
                <option value="57516">57516 Chongqing</option>
                <option value="57494">57494 Wuhan</option>
              </select>
            </div>
          </div>
          <div class="profile-controls">
            <span>{t("layers.parcelOrigin")}</span>
            <select class="sel-tlogp-parcel-level" value={layer.config?.parcelLevel || "surface"} onchange={(e) => handleConfigChange("parcelLevel", e.target.value)}>
              <option value="surface">{t("layers.surface")}</option>
              <option value="925">925 hPa</option>
              <option value="850">850 hPa</option>
              <option value="700">700 hPa</option>
              <option value="custom">{t("layers.custom")}</option>
            </select>
          </div>
        </div>

        <div class="config-subtab-pane" class:active={currentSubtab === "curves"} role="tabpanel">
          <div class="config-grid-2col">
            {#each [["showTemp", t("layers.temperature")], ["showDewpoint", t("layers.dewPoint")], ["showWind", t("layers.windBarbs")], ["showParcel", "Parcel"], ["showDryAdiabats", t("layers.dryAdiabats")], ["showMoistAdiabats", t("layers.moistAdiabats")], ["showMixingRatio", t("layers.mixingRatio")], ["showIndices", t("layers.indices")]] as [field, label]}
              <label><input type="checkbox" checked={layer.config?.[field] !== false} onchange={(e) => handleConfigChange(field, e.target.checked)} /> {label}</label>
            {/each}
          </div>
        </div>
      {:else if layer.type === "timeheight"}
        <div class="config-subtab-pane" class:active={currentSubtab === "point"} role="tabpanel">
          <div class="profile-section"><strong>📍 {t("layers.crossSectionPoint")}</strong></div>
          <div class="profile-controls">
            <label>Lon <input type="number" step="0.25" value={layer.config?.lon ?? 121.5} onchange={(e) => handleNumberChange("lon", e)} /></label>
            <label>Lat <input type="number" step="0.25" value={layer.config?.lat ?? 31.4} onchange={(e) => handleNumberChange("lat", e)} /></label>
          </div>
          <div class="profile-controls">
            <label>Start <input type="number" min="0" max="240" step="1" value={layer.config?.startHour ?? 0} onchange={(e) => handleNumberChange("startHour", e)} /></label>
            <label>End <input type="number" min="1" max="240" step="1" value={layer.config?.endHour ?? 144} onchange={(e) => handleNumberChange("endHour", e)} /></label>
            <label>Step <input type="number" min="1" max="24" step="1" value={layer.config?.stepHours ?? 12} onchange={(e) => handleNumberChange("stepHours", e)} /></label>
            <select value={layer.config?.timeDirection || "ltr"} onchange={(e) => handleConfigChange("timeDirection", e.target.value)}>
              <option value="ltr">{layer.config?.startHour ?? 0} → {layer.config?.endHour ?? 144}h</option>
              <option value="rtl">{layer.config?.endHour ?? 144} → {layer.config?.startHour ?? 0}h</option>
            </select>
          </div>
        </div>

        <div class="config-subtab-pane" class:active={currentSubtab === "fields"} role="tabpanel">
          <div class="config-grid-2col">
            {#each [["showRH", t("layers.rhFill")], ["showTemp", t("layers.temperature")], ["showVVel", t("layers.vvel")], ["showWind", t("layers.windBarbs")], ["showGridPointMarker", t("layers.mapMarker")]] as [field, label]}
              <label><input type="checkbox" checked={layer.config?.[field] !== false} onchange={(e) => handleConfigChange(field, e.target.checked)} /> {label}</label>
            {/each}
          </div>
        </div>
      {:else if layer.type === "lineheight"}
        <div class="config-subtab-pane" class:active={currentSubtab === "transect"} role="tabpanel">
          <div class="profile-section"><strong>📏 {t("layers.transectAB")}</strong></div>
          <div class="profile-controls profile-coordinates">
            <label>A Lon <input type="number" step="0.25" value={layer.config?.lon0 ?? 115} onchange={(e) => handleNumberChange("lon0", e)} /></label>
            <label>A Lat <input type="number" step="0.25" value={layer.config?.lat0 ?? 28} onchange={(e) => handleNumberChange("lat0", e)} /></label>
            <label>B Lon <input type="number" step="0.25" value={layer.config?.lon1 ?? 125} onchange={(e) => handleNumberChange("lon1", e)} /></label>
            <label>B Lat <input type="number" step="0.25" value={layer.config?.lat1 ?? 38} onchange={(e) => handleNumberChange("lat1", e)} /></label>
          </div>
          <div class="profile-controls">
            <label>N <select value={layer.config?.npoints ?? 41} onchange={(e) => handleConfigChange("npoints", parseInt(e.target.value, 10))}>{#each [11, 21, 41, 61, 81] as n}<option value={n}>{n}</option>{/each}</select></label>
            <button type="button" class="btn-inline" onclick={() => handleAction("config", { value: { lon0: layer.config?.lon0 ?? 115, lat0: layer.config?.lat0 ?? 28, lon1: layer.config?.lon1 ?? 125, lat1: layer.config?.lat1 ?? 38, npoints: layer.config?.npoints ?? 41 } })}>{t("layers.apply")}</button>
            <button type="button" class="btn-inline" onclick={() => handleAction("aux", { value: "drawLine" })}>{t("layers.draw")}</button>
            <button type="button" class="btn-inline" onclick={() => handleAction("aux", { value: "setA" })}>{t("layers.setA")}</button>
            <button type="button" class="btn-inline" onclick={() => handleAction("aux", { value: "setB" })}>{t("layers.setB")}</button>
            <button type="button" class="btn-inline" onclick={() => handleConfigChange("flipDirection", !layer.config?.flipDirection)}>{t("layers.flip")}</button>
          </div>
        </div>

        <div class="config-subtab-pane" class:active={currentSubtab === "fields"} role="tabpanel">
          <div class="config-grid-2col">
            {#each [["showRH", t("layers.rhFill")], ["showTemp", t("layers.temperature")], ["showVVel", t("layers.vvel")], ["showWind", t("layers.windBarbs")]] as [field, label]}
              <label><input type="checkbox" checked={layer.config?.[field] !== false} onchange={(e) => handleConfigChange(field, e.target.checked)} /> {label}</label>
            {/each}
          </div>
        </div>
      {:else if layer.type === "hovmoller"}
        <div class="config-subtab-pane" class:active={currentSubtab === "transect"} role="tabpanel">
          <div class="profile-section"><strong>📏 Hovmöller {t("layers.transectAB")}</strong></div>
          <div class="profile-controls profile-coordinates">
            <label>A Lon <input type="number" step="0.25" value={layer.config?.lon0 ?? 115} onchange={(e) => handleNumberChange("lon0", e)} /></label>
            <label>A Lat <input type="number" step="0.25" value={layer.config?.lat0 ?? 28} onchange={(e) => handleNumberChange("lat0", e)} /></label>
            <label>B Lon <input type="number" step="0.25" value={layer.config?.lon1 ?? 125} onchange={(e) => handleNumberChange("lon1", e)} /></label>
            <label>B Lat <input type="number" step="0.25" value={layer.config?.lat1 ?? 38} onchange={(e) => handleNumberChange("lat1", e)} /></label>
          </div>
          <div class="profile-controls">
            <label>Level <select value={layer.config?.level ?? 850} onchange={(e) => handleConfigChange("level", parseInt(e.target.value, 10))}>{#each [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200] as level}<option value={level}>{level} hPa</option>{/each}</select></label>
            <label>N <select value={layer.config?.npoints ?? 41} onchange={(e) => handleConfigChange("npoints", parseInt(e.target.value, 10))}>{#each [11, 21, 41, 61, 81] as n}<option value={n}>{n}</option>{/each}</select></label>
            <label>Start <input type="number" value={layer.config?.startHour ?? 0} onchange={(e) => handleNumberChange("startHour", e)} /></label>
            <label>End <input type="number" value={layer.config?.endHour ?? 144} onchange={(e) => handleNumberChange("endHour", e)} /></label>
            <label>Step <input type="number" value={layer.config?.stepHours ?? 12} onchange={(e) => handleNumberChange("stepHours", e)} /></label>
          </div>
          <div class="profile-controls">
            <button type="button" class="btn-inline" onclick={() => handleConfigChange("axisSwap", layer.config?.axisSwap === "time-x" ? "dist-x" : "time-x")}>{t("layers.swapAxes")}</button>
            <button type="button" class="btn-inline" onclick={() => handleConfigChange("timeDir", layer.config?.timeDir === "rev" ? "fwd" : "rev")}>{t("layers.reverseTime")}</button>
            <button type="button" class="btn-inline" onclick={() => handleAction("aux", { value: "drawLine" })}>{t("layers.draw")}</button>
            <button type="button" class="btn-inline" onclick={() => handleAction("aux", { value: "setA" })}>{t("layers.setA")}</button>
            <button type="button" class="btn-inline" onclick={() => handleAction("aux", { value: "setB" })}>{t("layers.setB")}</button>
          </div>
        </div>

        <div class="config-subtab-pane" class:active={currentSubtab === "fields"} role="tabpanel">
          <div class="config-grid-2col">
            {#each [["showRH", t("layers.rhFill")], ["showTemp", t("layers.temperature")], ["showVVel", t("layers.vvel")], ["showWind", t("layers.windBarbs")]] as [field, label]}
              <label><input type="checkbox" checked={layer.config?.[field] !== false} onchange={(e) => handleConfigChange(field, e.target.checked)} /> {label}</label>
            {/each}
          </div>
        </div>
      {:else if layer.type === "pmtiles"}
        <div class="config-subtab-pane" class:active={currentSubtab === "features"} role="tabpanel">
          <div class="config-row" style="flex-wrap: wrap;">
            <label>
              <input
                type="checkbox"
                class="chk-pmtiles-graticule"
                checked={layer.config?.showGraticule !== false}
                onchange={(e) => handleConfigChange("showGraticule", e.target.checked)}
              />
              <span>{currentLocale === "zh" ? "经纬网" : "Graticule"}</span>
            </label>
            <label>
              <input
                type="checkbox"
                class="chk-pmtiles-world"
                checked={layer.config?.showWorld !== false}
                onchange={(e) => handleConfigChange("showWorld", e.target.checked)}
              />
              <span>{currentLocale === "zh" ? "国界" : "World"}</span>
            </label>
            <label>
              <input
                type="checkbox"
                class="chk-pmtiles-provinces"
                checked={layer.config?.showProvinces !== false}
                onchange={(e) => handleConfigChange("showProvinces", e.target.checked)}
              />
              <span>{currentLocale === "zh" ? "省界" : "Provinces"}</span>
            </label>
            <label>
              <input
                type="checkbox"
                class="chk-pmtiles-cities"
                checked={Boolean(layer.config?.showCities)}
                onchange={(e) => handleConfigChange("showCities", e.target.checked)}
              />
              <span>{currentLocale === "zh" ? "城市" : "Cities"}</span>
            </label>
          </div>
        </div>

        <div class="config-subtab-pane" class:active={currentSubtab === "basemap"} role="tabpanel">
          <div class="config-row" style="margin-top: 4px;">
            <label for="sel-basemap-proj-{layer.id}" class="select-label">{t("layers.proj.label")}</label>
            <select
              id="sel-basemap-proj-{layer.id}"
              class="sel-basemap-proj"
              value={layer.config?.projection || "mercator"}
              onchange={(e) => handleConfigChange("projection", e.target.value)}
            >
              <option value="mercator">🗺️ Mercator (2D)</option>
              <option value="globe">🌍 Globe (3D)</option>
              <option value="vertical-perspective">🪐 Perspective (3D)</option>
            </select>
          </div>
        </div>
      {:else if layer.type === "plugin-wind-barbs" || (layer.type === "plugin-geojson" && Array.isArray(layer._pluginPointsData))}
        {@const availablePalettes = Object.keys(COLORMAPS).filter((k) => !k.startsWith("palette:"))}
        <div class="config-subtab-pane" class:active={currentSubtab === "general"} role="tabpanel">
          <div class="config-row">
            <label for="sel-plugin-cm-{layer.id}" class="select-label">{currentLocale === "zh" ? "色标" : "Palette"}</label>
            <select
              id="sel-plugin-cm-{layer.id}"
              class="sel-palette-file"
              value={layer.colormap || layer.config?.colormap || ""}
              onchange={(e) => handleConfigChange("colormap", e.target.value)}
            >
              {#if layer.colormap && !availablePalettes.includes(layer.colormap)}
                <option value={layer.colormap}>{layer.colormap}</option>
              {/if}
              {#each availablePalettes as cmName}
                <option value={cmName}>{cmName}</option>
              {/each}
            </select>
          </div>
          <div class="config-row">
            <span>{currentLocale === "zh" ? "缩放" : "Plot Scale"}</span>
            <input
              type="range"
              class="slider-plot-scale"
              min="70"
              max="160"
              step="5"
              value={Math.round((layer.config?.plotScale ?? 1.0) * 100)}
              oninput={(e) => handleConfigChange("plotScale", parseInt(e.target.value, 10) / 100)}
            />
            <span class="opacity-label">{(layer.config?.plotScale ?? 1.0).toFixed(2)}×</span>
          </div>
          <div class="config-row">
            <span>{t("layers.opacity")}</span>
            <input
              type="range"
              class="slider-fill-opacity"
              min="10"
              max="100"
              value={Math.round((layer.config?.opacity ?? 0.95) * 100)}
              oninput={(e) => handleConfigChange("opacity", parseInt(e.target.value, 10) / 100)}
            />
            <span class="opacity-label">{Math.round((layer.config?.opacity ?? 0.95) * 100)}%</span>
          </div>
          <div class="config-row" style="flex-wrap: wrap;">
            <label>
              <input
                type="checkbox"
                checked={layer.config?.showLabels !== false}
                onchange={(e) => handleConfigChange("showLabels", e.target.checked)}
              />
              <span>{currentLocale === "zh" ? "数值标注" : "Labels"}</span>
            </label>
            {#if layer.type === "plugin-wind-barbs"}
              <label>
                <input
                  type="checkbox"
                  checked={layer.config?.colorBySpeed !== false}
                  onchange={(e) => handleConfigChange("colorBySpeed", e.target.checked)}
                />
                <span>{currentLocale === "zh" ? "按风速着色" : "Color by Speed"}</span>
              </label>
            {/if}
          </div>
        </div>
      {:else}
        <div class="config-subtab-pane" class:active={currentSubtab === "general"} role="tabpanel">
          <div class="config-row">
            <span>Type: {layer.type || "generic"}</span>
            {#if layer.name}<span>({layer.name})</span>{/if}
          </div>
          {#if layer.config?.opacity !== undefined}
            <div class="config-row">
              <span>{t("layers.opacity")}</span>
              <input
                type="range"
                class="slider-fill-opacity"
                min="10"
                max="100"
                value={Math.round((layer.config?.opacity ?? 1) * 100)}
                oninput={(e) => handleConfigChange("opacity", parseInt(e.target.value, 10) / 100)}
              />
              <span class="opacity-label">{Math.round((layer.config?.opacity ?? 1) * 100)}%</span>
            </div>
          {/if}
        </div>
      {/if}

      {#if layer.type !== "pmtiles"}
        <div class="config-subtab-pane" class:active={currentSubtab === "time"} role="tabpanel">
          <div class="config-time-section">
            <div class="time-section-header">
              <span class="section-title">{t("layers.obsTimeMatching")}</span>
              {#if layer.status === "missing"}
      <span
        class="layer-row-time-chip status-missing"
        title={currentLocale === "zh" ? "当前时间暂无数据（或超出24小时有效窗口）" : "No data available for this time (or >24h gap)"}
      >
        <span class="chip-status-dot" style="color: var(--text-secondary, #8b949e);">⊘</span>
        <span class="chip-time">{currentLocale === "zh" ? "暂无数据" : "No Data"}</span>
      </span>
    {:else if resolvedStatus && resolvedStatus.actualTimeZ && resolvedStatus.actualTimeZ !== "--:--Z"}
                <span
                  class="resolved-pill"
                  class:pill-desync={resolvedStatus.isDesync}
                  class:pill-soft-stale={resolvedStatus.status === "soft-stale"}
                  class:pill-hard-stale={resolvedStatus.isHardStale}
                  title={resolvedStatus.statusText}
                >
                  <span class="status-indicator">{resolvedStatus.statusIcon}</span>
                  {resolvedStatus.actualTimeZ} ({resolvedStatus.ageStr})
                </span>
              {/if}
            </div>

            <div class="config-row config-row-wrap">
              <label class="inline-control">
                <span>{t("layers.policy")}</span>
                <select
                  class="sel-time-policy"
                  value={layer.policy || layer.config?.policy || "nearest"}
                  onchange={(e) => {
                    handleConfigChange("policy", e.target.value);
                    layer.policy = e.target.value;
                  }}
                  title="Time matching policy per §2.2"
                >
                  <option value="nearest">{t("layers.policy.nearest")}</option>
                  <option value="latest-at">{t("layers.policy.latestAt")}</option>
                  <option value="hold">{t("layers.policy.hold")}</option>
                  <option value="interpolate">{t("layers.policy.interpolate")}</option>
                </select>
              </label>

              <label class="inline-control">
                <span>{t("layers.tolerance")}</span>
                <select
                  class="sel-time-tolerance"
                  value={String(layer.tolerance ?? layer.config?.tolerance ?? "default")}
                  onchange={(e) => {
                    const val = e.target.value === "default" ? null : e.target.value;
                    handleConfigChange("tolerance", val);
                    layer.tolerance = val;
                  }}
                  title="Tolerance window before layer goes stale (§2.2)"
                >
                  <option value="default">Element Default</option>
                  <option value="5m">5 min</option>
                  <option value="10m">10 min (Radar)</option>
                  <option value="20m">20 min (Satellite)</option>
                  <option value="30m">30 min</option>
                  <option value="1h">1 hour (METAR)</option>
                  <option value="3h">3 hours (Synoptic/MSLP)</option>
                  <option value="6h">6 hours (Sounding/Meso)</option>
                  <option value="12h">12 hours</option>
                  <option value="24h">24 hours</option>
                  <option value="unlimited">Unlimited</option>
                </select>
              </label>
            </div>

            <div class="config-row config-row-wrap offset-row">
              <label class="inline-control wide-control">
                <span>{t("layers.timeOffset")}</span>
                <input
                  type="text"
                  class="input-time-offset"
                  value={formatOffset(layer.offset ?? layer.config?.offset ?? 0)}
                  placeholder="e.g. T - 30m, T + 1h"
                  onchange={(e) => {
                    const parsed = parseOffset(e.target.value);
                    handleConfigChange("offset", parsed);
                    layer.offset = parsed;
                  }}
                  title="Intentional time offset (§2.7). Badge turns blue so intentional desync is never confused with staleness."
                />
              </label>
              <div class="offset-quick-buttons">
                <button type="button" class="btn-offset-preset" onclick={() => { handleConfigChange("offset", -30); layer.offset = -30; }}>−30m</button>
                <button type="button" class="btn-offset-preset" onclick={() => { handleConfigChange("offset", -60); layer.offset = -60; }}>−1h</button>
                <button type="button" class="btn-offset-preset" onclick={() => { handleConfigChange("offset", 0); layer.offset = 0; }}>{t("layers.sync0")}</button>
              </div>
            </div>
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .layer-item {
    background: var(--bg-card, rgba(22, 27, 34, 0.85));
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 6px;
    overflow: hidden;
    transition: border-color 0.15s ease, background-color 0.15s ease;
    box-sizing: border-box;
  }

  .layer-item:hover {
    border-color: #58a6ff;
  }

  .layer-row {
    display: flex;
    align-items: center;
    padding: 8px 10px;
    gap: 8px;
    min-height: 38px;
    cursor: pointer;
    user-select: none;
    box-sizing: border-box;
  }

  .layer-row:hover {
    background: var(--bg-hover, rgba(255, 255, 255, 0.04));
  }

  .btn-vis {
    background: transparent;
    border: none;
    color: #8b949e;
    cursor: pointer;
    font-size: 13px;
    padding: 2px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 4px;
    flex-shrink: 0;
  }

  .btn-vis.active {
    color: #58a6ff;
  }

  .btn-vis:hover {
    background: rgba(255, 255, 255, 0.1);
  }

  .layer-color-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .layer-name {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    line-height: 1.3;
    font-weight: 500;
    color: var(--text-primary, #e6edf3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    display: block;
  }

  .layer-row.layer-hidden .layer-name {
    opacity: 0.55;
    text-decoration: line-through;
  }

  .btn-config {
    background: transparent;
    border: none;
    color: #8b949e;
    cursor: pointer;
    font-size: 13px;
    padding: 2px;
    border-radius: 4px;
    flex-shrink: 0;
    transition: color 0.15s ease;
  }

  .btn-config.open {
    color: #58a6ff;
  }

  .btn-remove {
    background: transparent;
    border: none;
    color: #8b949e;
    cursor: pointer;
    font-size: 12px;
    padding: 2px 4px;
    border-radius: 4px;
    flex-shrink: 0;
  }

  .btn-remove:hover {
    color: #f85149;
    background: rgba(248, 81, 73, 0.15);
  }

  .layer-config {
    padding: 10px 12px 12px 12px;
    border-top: 1px solid var(--border-color, rgba(48, 54, 61, 0.6));
    background: var(--bg-subtle, rgba(13, 17, 23, 0.6));
    box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.18);
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }

  .config-subtabs-nav {
    display: flex;
    align-items: center;
    gap: 4px;
    border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.08));
    padding-bottom: 8px;
    margin-bottom: 2px;
    overflow-x: auto;
    scrollbar-width: thin;
    scrollbar-color: rgba(139, 148, 158, 0.4) transparent;
  }

  .config-subtabs-nav::-webkit-scrollbar {
    height: 4px;
  }

  .config-subtabs-nav::-webkit-scrollbar-thumb {
    background: rgba(139, 148, 158, 0.4);
    border-radius: 2px;
  }

  .config-subtab-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 999px;
    font-size: 11px;
    color: var(--text-secondary, #8b949e);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
    white-space: nowrap;
    flex-shrink: 0;
    line-height: 1.2;
    user-select: none;
  }

  .config-subtab-btn:hover {
    background: var(--bg-hover, rgba(255, 255, 255, 0.08));
    color: var(--text-primary, #c9d1d9);
  }

  .config-subtab-btn:focus-visible {
    outline: 2px solid #58a6ff;
    outline-offset: 1px;
  }

  .config-subtab-btn.active {
    background: rgba(56, 139, 253, 0.15);
    border-color: rgba(88, 166, 255, 0.55);
    color: #58a6ff;
    font-weight: 600;
  }

  .subtab-icon {
    font-size: 11px;
  }

  .subtab-title {
    font-size: 11px;
  }

  .subtab-dot {
    font-size: 8px;
    line-height: 1;
    margin-left: 2px;
  }

  .subtab-dot.dot-blue {
    color: #58a6ff;
  }

  .subtab-dot.dot-red {
    color: #f85149;
  }

  .subtab-dot.dot-amber {
    color: #d29922;
  }

  .config-subtab-pane {
    display: none;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }

  .config-subtab-pane.active {
    display: flex;
    animation: config-pane-in 0.15s ease-out;
  }

  @keyframes config-pane-in {
    from {
      opacity: 0;
      transform: translateY(2px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .config-subtab-pane.active {
      animation: none;
    }
  }

  .config-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    color: var(--text-secondary, #8b949e);
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
    row-gap: 6px;
    min-height: 24px;
  }

  .config-row input[type="number"],
  .config-row input[type="text"],
  .config-row select {
    background: var(--bg-secondary, #161b22);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 4px;
    color: var(--text-primary, #e6edf3);
    padding: 3px 6px;
    font-size: 11px;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .config-row input[type="number"]:focus,
  .config-row input[type="text"]:focus,
  .config-row select:focus {
    outline: none;
    border-color: #58a6ff;
    box-shadow: 0 0 0 2px rgba(88, 166, 255, 0.25);
  }

  .config-row input[type="checkbox"],
  .config-row input[type="range"] {
    accent-color: var(--accent-blue, #388bfd);
  }

  .config-row-wrap {
    justify-content: flex-start;
  }

  .inline-control {
    display: inline-flex !important;
    align-items: center;
    gap: 4px !important;
  }

  .inline-control input[type="number"] {
    width: 48px;
  }

  .wide-control {
    flex: 1 1 150px;
  }

  .wide-control input[type="text"] {
    min-width: 100px;
    flex: 1;
  }

  .interval-editor input {
    width: 58px;
    min-width: 0;
  }

  .btn-inline {
    padding: 3px 7px;
    background: var(--bg-card, #21262d);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 4px;
    color: var(--text-primary, #e6edf3);
    font-size: 10px;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }

  .btn-inline:hover {
    background: var(--bg-hover, #30363d);
    border-color: var(--accent-blue, #58a6ff);
    color: var(--accent-blue, #58a6ff);
  }

  .palette-row {
    justify-content: flex-start;
  }

  .palette-row label {
    min-width: 58px;
  }

  .sel-palette,
  .sel-contour-element,
  .profile-controls select {
    min-width: 0;
    max-width: 100%;
    flex: 1;
    background: var(--bg-secondary, #161b22);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    border-radius: 4px;
    padding: 3px 5px;
    font-size: 10px;
  }

  .station-scale-row {
    align-items: center;
    gap: 8px;
  }

  .slider-plot-scale {
    flex: 1;
    min-width: 80px;
    accent-color: var(--accent-blue, #58a6ff);
    cursor: pointer;
  }

  .btn-plot-scale-val {
    min-width: 44px;
    padding: 2px 5px;
    border-radius: 4px;
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
    background: var(--bg-input, rgba(255, 255, 255, 0.06));
    color: var(--text-primary, #e6edf3);
    font-family: 'SF Mono', ui-monospace, monospace;
    font-size: 11px;
    text-align: center;
    cursor: pointer;
  }

  .btn-plot-scale-val:hover {
    border-color: var(--accent-blue, #58a6ff);
  }

  .wind-contour-row {
    align-items: center;
  }

  .profile-section {
    color: var(--text-secondary, #8b949e);
    font-size: 11px;
    border-top: 1px solid rgba(48, 54, 61, 0.6);
    padding-top: 6px;
  }

  .profile-controls {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    font-size: 10px;
    color: var(--text-secondary, #8b949e);
  }

  .profile-controls label {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }

  .profile-controls input[type="number"] {
    width: 58px;
    min-width: 0;
    padding: 3px 4px;
    background: var(--bg-secondary, #161b22);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 4px;
    color: var(--text-primary, #e6edf3);
    font-size: 10px;
  }

  .profile-coordinates input[type="number"] {
    width: 48px;
  }

  .config-grid-2col {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
    border-top: 1px solid rgba(48, 54, 61, 0.6);
    padding-top: 6px;
  }

  .config-grid-2col label {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 10px;
    color: var(--text-primary, #e6edf3);
  }

  .config-row label {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    color: var(--text-primary, #e6edf3);
  }

  .slider-fill-opacity {
    width: 70px;
    accent-color: var(--accent-blue, #388bfd);
  }

  .opacity-label {
    font-size: 10px;
    font-family: var(--font-mono, monospace);
    color: var(--text-secondary, #8b949e);
  }

  .lbl-temp {
    color: var(--accent-red, #f85149);
  }

  .lbl-dew {
    color: var(--accent-green, #3fb950);
  }

  .lbl-press {
    color: var(--accent-blue, #58a6ff);
  }

  .lbl-snow-depth {
    color: var(--accent-cyan, #56d4dd);
  }

  .lbl-vis {
    color: var(--accent-yellow, #ffd43b);
  }

  .lbl-station-id {
    font-weight: 500;
    color: var(--accent-blue, #58a6ff);
  }

  .sel-basemap-proj,
  .sel-basemap-projection {
    background: var(--bg-secondary, #161b22);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 11px;
    min-width: 140px;
    max-width: 100%;
    outline: none;
  }

  .select-label {
    color: var(--text-secondary, #8b949e);
    font-size: 11px;
    display: flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }

  .layer-row-time-chip {
    font-size: 9.5px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.06);
    color: var(--text-secondary, #8b949e);
    font-weight: 500;
    margin-left: auto;
    margin-right: 4px;
    white-space: nowrap;
    border: 1px solid transparent;
  }

  .layer-row-time-chip.status-desync {
    background: rgba(56, 139, 253, 0.15);
    border-color: rgba(56, 139, 253, 0.4);
    color: #79c0ff;
  }

  .layer-row-time-chip.status-soft-stale {
    background: rgba(210, 153, 34, 0.15);
    border-color: rgba(210, 153, 34, 0.35);
    color: #e3b341;
  }

  .layer-row-time-chip.status-hard-stale {
    background: rgba(248, 81, 73, 0.18);
    border-color: rgba(248, 81, 73, 0.45);
    color: #ff7b72;
  }

  .layer-row-time-chip.status-missing {
    background: rgba(139, 148, 158, 0.14);
    border-color: rgba(139, 148, 158, 0.38);
    color: var(--text-secondary, #8b949e);
  }

  .chip-status-dot {
    font-size: 8px;
    line-height: 1;
  }

  .chip-age {
    opacity: 0.85;
  }

  .config-time-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    background: var(--bg-card, rgba(0, 0, 0, 0.25));
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.08));
    border-radius: 6px;
    margin-top: 6px;
  }

  .time-section-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-primary, #e6edf3);
  }

  .resolved-pill {
    font-size: 10px;
    font-weight: 500;
    padding: 1px 7px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.08);
    color: var(--text-secondary, #8b949e);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid transparent;
  }

  .resolved-pill.pill-desync {
    background: rgba(56, 139, 253, 0.2);
    border-color: rgba(56, 139, 253, 0.5);
    color: #79c0ff;
  }

  .resolved-pill.pill-soft-stale {
    background: rgba(210, 153, 34, 0.2);
    border-color: rgba(210, 153, 34, 0.45);
    color: #e3b341;
  }

  .resolved-pill.pill-hard-stale {
    background: rgba(248, 81, 73, 0.22);
    border-color: rgba(248, 81, 73, 0.5);
    color: #ff7b72;
  }

  .status-indicator {
    font-size: 9px;
  }

  .offset-row {
    align-items: flex-end;
  }

  .input-time-offset {
    background: var(--bg-secondary, #161b22);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 11px;
    outline: none;
    font-family: var(--font-mono, monospace);
  }

  .offset-quick-buttons {
    display: flex;
    gap: 4px;
    padding-bottom: 1px;
  }

  .btn-offset-preset {
    background: var(--bg-card, #21262d);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #c9d1d9);
    border-radius: 4px;
    padding: 2px 7px;
    font-size: 10px;
    cursor: pointer;
    font-family: var(--font-mono, monospace);
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .btn-offset-preset:hover {
    background: var(--bg-hover, #30363d);
    color: var(--accent-blue, #58a6ff);
    border-color: var(--accent-blue, #58a6ff);
  }

  .sel-time-policy,
  .sel-time-tolerance {
    background: var(--bg-secondary, #161b22);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    color: var(--text-primary, #e6edf3);
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 11px;
    outline: none;
  }


</style>

