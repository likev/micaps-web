<script>
  import { ui } from "../lib/stores/ui.svelte.js";
  import {
    layersByWindow,
    syncLayersState,
    getLayers,
    addLayer,
    deleteLayer,
    reorderLayers,
    getCurrentActiveWinId,
    getCurrentActiveWinTitle,
  } from "../lib/stores/layers.svelte.js";
  import { getWindowById } from "../lib/stores/tabs.svelte.js";
  import LayerRow from "./LayerRow.svelte";
  import StatusPanel from "./StatusPanel.svelte";
  import { resolveLayerTime, parseTimestamp, getReferenceNowMs } from "../utils/timeResolver.js";
  import { formatFy4bChannel } from "../utils/fy4bChannels.js";
  import { groupWindowLayersByDataset } from "../lib/services/appWorkflow.js";
  import { getGlobalLocale, localizeEntityName, t } from "../lib/stores/i18n.svelte.js";

  let {
    winId = null,
    onLayerAction = null,
    onFocusGroup = null,
    onToggleGroupVisible = null,
    onRemoveGroup = null,
  } = $props();

  let activeWinId = $derived(winId || getCurrentActiveWinId());
  let winObj = $derived(getWindowById(activeWinId));
  let panelTab = $state("layers"); // "layers" or "status"
  let autoHideStale = $state(false);

  let cursorTime = $derived.by(() => {
    if (winObj?.isObservation) {
      return (
        winObj?.wallClockCursor ||
        (winObj?.obsTime ? parseTimestamp(winObj.obsTime) : null) ||
        (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
        getReferenceNowMs()
      );
    }
    const nwpValidTime = winObj?.forecastCycle
      ? parseTimestamp({ cycle: winObj.forecastCycle, period: winObj.period ?? 0 })
      : null;
    return (
      nwpValidTime ||
      winObj?.wallClockCursor ||
      (typeof window !== "undefined" && window.__MICAPS_CURSOR__) ||
      getReferenceNowMs()
    );
  });

  $effect(() => {
    if (typeof window !== "undefined" && cursorTime) {
      window.__MICAPS_CURSOR__ = cursorTime;
    }
  });

  let winTitle = $derived(
    winObj
      ? (() => {
          const raw = winObj.title ? String(winObj.title).replace(/^W\d+:\s*/, "") : "";
          if (raw) return `W${winObj.winIdx + 1}: ${raw}`;
          const groupName = winObj.activeGroup?.name ? String(winObj.activeGroup.name).replace(/^W\d+:\s*/, "") : "";
          return groupName ? `W${winObj.winIdx + 1}: ${groupName}` : `Window ${winObj.winIdx + 1}`;
        })()
      : getCurrentActiveWinTitle()
  );

  $effect(() => {
    if (activeWinId && !layersByWindow[activeWinId]) {
      syncLayersState(activeWinId);
    }
  });

  let layers = $derived(getLayers(activeWinId) || []);
  let count = $derived(layers.length);
  let currentLocale = $derived(getGlobalLocale());

  let groupedLayers = $derived.by(() => {
    // Touch reactive focus and level fields explicitly for Svelte 5 tracking
    const _focusId = winObj?.focusedGroupId || winObj?.activeGroup?.focusedGroupId;
    const _level = winObj?.level;
    void _focusId;
    void _level;
    return groupWindowLayersByDataset(layers, winObj?.activeGroup || null);
  });

  function isGroupFy4b(meta) {
    if (!meta) return false;
    return Boolean(
      meta.id?.toLowerCase().includes("fy4") ||
      meta.name?.toUpperCase().includes("FY-4") ||
      meta.name?.toUpperCase().includes("FY4") ||
      meta.path?.toUpperCase().includes("FY4") ||
      (Array.isArray(meta.levels) && meta.levels.length === 15 && meta.levels[0] === 1)
    );
  }

  function formatGroupLevelBadge(meta) {
    if (!meta || meta.hasLevel === false || meta.level === null || meta.level === undefined || meta.level === "") {
      return "";
    }
    if (isGroupFy4b(meta)) {
      return `Ch${String(meta.level).padStart(2, "0")}`;
    }
    if (Array.isArray(meta.levels) && meta.levels.some((l) => Number(l) > 1050)) {
      const num = parseInt(meta.level, 10);
      if (!isNaN(num)) {
        return num >= 1000 ? `${(num / 1000).toFixed(num % 1000 === 0 ? 0 : 1)} km` : `${num} m`;
      }
      return `${meta.level} m`;
    }
    return `${meta.level} hPa`;
  }

  function formatGroupLevelTooltip(meta) {
    if (!meta || meta.hasLevel === false || meta.level === null || meta.level === undefined) return "";
    if (isGroupFy4b(meta)) return formatFy4bChannel(meta.level);
    return formatGroupLevelBadge(meta);
  }

  function handleFocusGroup(groupId) {
    if (!groupId || !onFocusGroup) return;
    onFocusGroup(groupId, activeWinId);
  }

  function handleToggleGroupVis(group) {
    const anyVisible = group.items.some((e) => e.layer?.visible !== false);
    const nextVis = !anyVisible;
    if (onToggleGroupVisible) {
      onToggleGroupVisible(group.id, nextVis, activeWinId);
    } else {
      for (const entry of group.items) {
        if (entry.layer) {
          entry.layer.visible = nextVis;
          if (onLayerAction) {
            onLayerAction({ action: "visibility", layer: entry.layer, value: nextVis, winId: activeWinId });
          }
        }
      }
    }
  }

  function handleRemoveGroup(groupId) {
    if (onRemoveGroup) {
      onRemoveGroup(groupId, activeWinId);
    }
  }

  // Hidden compatibility states for automated tests
  let contourLayer = $derived(layers.find((l) => l.type === "contour"));
  let stationLayer = $derived(layers.find((l) => l.type === "station"));
  let pmtilesLayer = $derived(layers.find((l) => l.type === "pmtiles"));
  let isobandVis = $derived(contourLayer ? contourLayer.visible && contourLayer.config?.showFill !== false : true);
  let isolineVis = $derived(contourLayer ? contourLayer.visible && contourLayer.config?.showLine !== false : true);
  let stationVis = $derived(stationLayer ? stationLayer.visible : true);
  let pmtilesVis = $derived(pmtilesLayer ? pmtilesLayer.visible : true);
  let hasRaster = $derived(layers.some((l) => l.visible && l.config?.showRaster));
  let hasWind = $derived(layers.some((l) => l.visible && l.config?.showWind));
  let opacityVal = $derived(Math.round((contourLayer?.config?.opacity ?? 0.75) * 100));

  function handleToggleVisible(layer) {
    layer.visible = !layer.visible;
    if (onLayerAction) {
      onLayerAction({ action: "visibility", layer, value: layer.visible, winId: activeWinId });
    }
  }

  function handleToggleExpanded(layerId) {
    ui.expandedLayerId = ui.expandedLayerId === layerId ? null : layerId;
  }

  function handleRemoveLayer(layer) {
    deleteLayer(layer.id, activeWinId);
    if (onLayerAction) {
      onLayerAction({ action: "remove", layer, winId: activeWinId });
    }
  }

  let hiddenStaleLayers = $derived(
    autoHideStale
      ? layers.filter((l) => {
          const res = resolveLayerTime(l, cursorTime);
          return res.isHardStale || res.status === "hard-stale";
        })
      : []
  );

  function handleToggleAutoHide(val) {
    autoHideStale = val;
    if (val) {
      for (const layer of layers) {
        const res = resolveLayerTime(layer, cursorTime);
        if (res.isHardStale || res.status === "hard-stale") {
          if (layer.visible) {
            layer._autoHiddenByStale = true;
            layer.visible = false;
            if (onLayerAction) {
              onLayerAction({ action: "visibility", layer, value: false, winId: activeWinId });
            }
          }
        }
      }
    } else {
      for (const layer of layers) {
        if (layer._autoHiddenByStale) {
          layer._autoHiddenByStale = false;
          layer.visible = true;
          if (onLayerAction) {
            onLayerAction({ action: "visibility", layer, value: true, winId: activeWinId });
          }
        }
      }
    }
  }

  let draggedIdx = $state(null);

  function handleMoveLayer(fromIdx, toIdx) {
    if (toIdx < 0 || toIdx >= layers.length || fromIdx === toIdx) return;
    reorderLayers(fromIdx, toIdx, activeWinId);
    if (onLayerAction) {
      onLayerAction({ action: "reorder", fromIdx, toIdx, winId: activeWinId });
    }
  }

  function handleDragStart(e, idx) {
    draggedIdx = idx;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(idx));
    }
  }

  function handleDragOver(e, idx) {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "move";
    }
  }

  function handleDrop(e, idx) {
    e.preventDefault();
    if (draggedIdx !== null && draggedIdx !== idx) {
      handleMoveLayer(draggedIdx, idx);
    }
    draggedIdx = null;
  }

  function handleRowAction(event) {
    if (onLayerAction) {
      onLayerAction({ ...event, winId: event?.winId || activeWinId });
    }
  }
</script>

{#if ui.layersOpen && !ui.configOpen}
  <div id="layer-control" class="panel layers-panel" role="region" aria-label="Layers Manager">
    <div class="panel-title">
      <div class="panel-title-left">
        <div class="panel-subtabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === "layers"}
            class="subtab-btn"
            class:active={panelTab === "layers"}
            onclick={() => (panelTab = "layers")}
          >
            {t("layers.subtab.layers")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === "status"}
            class="subtab-btn"
            class:active={panelTab === "status"}
            onclick={() => (panelTab = "status")}
            title="Observation Age and Staleness Status (§2.5)"
          >
            {t("layers.subtab.status")}
          </button>
        </div>

        {#if winTitle}
          <span class="win-target-badge" title={winTitle}>{winTitle}</span>
        {/if}
      </div>
      <span class="badge" id="layer-count">{count}</span>
    </div>

    {#if autoHideStale && hiddenStaleLayers.length > 0}
      <div class="stale-hidden-chip" title="Click to show stale layers">
        <span class="stale-hidden-icon">⚠️</span>
        <span class="stale-hidden-text">{t("layers.staleHidden", { count: hiddenStaleLayers.length, s: hiddenStaleLayers.length > 1 ? "s" : "" })}</span>
        <button
          type="button"
          class="btn-unhide-stale"
          onclick={() => handleToggleAutoHide(false)}
        >{t("layers.show")}</button>
      </div>
    {/if}

    {#if panelTab === "layers"}
      <div class="layers-manage-container" id="layers-list">
        {#each groupedLayers.groups as group (group.id)}
          {@const groupAnyVisible = group.items.some((e) => e.layer?.visible !== false)}
          {@const groupRemovable = group.items.some((e) => e.layer?.removable !== false)}
          {@const levelBadge = formatGroupLevelBadge(group.meta)}
          <div
            class="dataset-group-card"
            class:focused={group.isFocused}
            data-group-id={group.id}
            data-focused={group.isFocused ? "true" : "false"}
          >
            <div
              class="dataset-group-header"
              role="button"
              tabindex="0"
              aria-pressed={group.isFocused}
              title={t("layers.group.focusTitle")}
              onclick={() => handleFocusGroup(group.id)}
              onkeydown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleFocusGroup(group.id);
                }
              }}
            >
              <div class="dataset-group-title-wrap">
                <span class="dataset-group-focus-dot" aria-hidden="true"></span>
                <span class="dataset-group-name" title={localizeEntityName(group.meta, currentLocale)}>
                  {localizeEntityName(group.meta, currentLocale)}
                </span>
              </div>
              <div class="dataset-group-actions">
                {#if levelBadge}
                  <span class="dataset-group-level-pill" title={formatGroupLevelTooltip(group.meta)}>{levelBadge}</span>
                {/if}
                {#if group.isFocused && groupedLayers.groups.length > 1}
                  <span class="dataset-group-active-badge">{t("layers.group.active")}</span>
                {/if}
                <button
                  type="button"
                  class="dataset-group-btn"
                  title={t("layers.group.toggleVisTitle")}
                  onclick={(e) => {
                    e.stopPropagation();
                    handleToggleGroupVis(group);
                  }}
                >
                  {groupAnyVisible ? "👁" : "🚫"}
                </button>
                {#if groupRemovable && onRemoveGroup}
                  <button
                    type="button"
                    class="dataset-group-btn dataset-group-remove"
                    title={t("layers.group.removeTitle")}
                    onclick={(e) => {
                      e.stopPropagation();
                      handleRemoveGroup(group.id);
                    }}
                  >
                    ✕
                  </button>
                {/if}
              </div>
            </div>

            <div class="dataset-group-layers">
              {#each group.items as entry (entry.layer.id)}
                <div
                  class="layer-row-drag-wrapper"
                  draggable="true"
                  role="listitem"
                  ondragstart={(e) => handleDragStart(e, entry.globalIndex)}
                  ondragover={(e) => handleDragOver(e, entry.globalIndex)}
                  ondrop={(e) => handleDrop(e, entry.globalIndex)}
                  onclick={() => {
                    if (!group.isFocused) handleFocusGroup(group.id);
                  }}
                >
                  <LayerRow
                    layer={entry.layer}
                    {cursorTime}
                    expanded={ui.expandedLayerId === entry.layer.id}
                    isFirst={entry.globalIndex === 0}
                    isLast={entry.globalIndex === layers.length - 1}
                    onMoveUp={() => handleMoveLayer(entry.globalIndex, entry.globalIndex - 1)}
                    onMoveDown={() => handleMoveLayer(entry.globalIndex, entry.globalIndex + 1)}
                    onToggleExpanded={() => handleToggleExpanded(entry.layer.id)}
                    onToggleVisible={() => handleToggleVisible(entry.layer)}
                    onRemove={() => handleRemoveLayer(entry.layer)}
                    onLayerAction={handleRowAction}
                  />
                </div>
              {/each}
            </div>
          </div>
        {/each}

        {#if groupedLayers.baseLayers.length > 0}
          {#if groupedLayers.groups.length > 0}
            <div class="basemap-group-divider">
              <span>{t("layers.group.basemap")}</span>
            </div>
          {/if}
          {#each groupedLayers.baseLayers as entry (entry.layer.id)}
            <div
              class="layer-row-drag-wrapper"
              draggable="true"
              role="listitem"
              ondragstart={(e) => handleDragStart(e, entry.globalIndex)}
              ondragover={(e) => handleDragOver(e, entry.globalIndex)}
              ondrop={(e) => handleDrop(e, entry.globalIndex)}
            >
              <LayerRow
                layer={entry.layer}
                {cursorTime}
                expanded={ui.expandedLayerId === entry.layer.id}
                isFirst={entry.globalIndex === 0}
                isLast={entry.globalIndex === layers.length - 1}
                onMoveUp={() => handleMoveLayer(entry.globalIndex, entry.globalIndex - 1)}
                onMoveDown={() => handleMoveLayer(entry.globalIndex, entry.globalIndex + 1)}
                onToggleExpanded={() => handleToggleExpanded(entry.layer.id)}
                onToggleVisible={() => handleToggleVisible(entry.layer)}
                onRemove={() => handleRemoveLayer(entry.layer)}
                onLayerAction={handleRowAction}
              />
            </div>
          {/each}
        {/if}
      </div>
    {:else}
      <div class="layers-manage-container" id="layers-list">
        <StatusPanel
          {layers}
          {cursorTime}
          onToggleVisible={handleToggleVisible}
          {autoHideStale}
          onToggleAutoHide={handleToggleAutoHide}
        />
      </div>
    {/if}

    <!-- Hidden compatibility elements for automated test suites (§11 R4) -->
    <div class="compat-hidden-tests" aria-hidden="true">
      <input type="checkbox" id="chk-contourf" checked={isobandVis} />
      <input type="checkbox" id="chk-contour" checked={isolineVis} />
      <input type="checkbox" id="chk-station" checked={stationVis} />
      <input type="checkbox" id="chk-pmtiles" checked={pmtilesVis} />
      <input type="checkbox" id="chk-raster" checked={hasRaster} />
      <input type="checkbox" id="chk-wind" checked={hasWind} />
      <input type="range" id="slider-opacity" min="10" max="100" value={opacityVal} />
      <span id="opacity-val">{opacityVal}%</span>
    </div>
  </div>
{:else}
  <div id="layer-control" class="panel layers-panel hidden"></div>
{/if}

<style>
  .layer-row-drag-wrapper {
    cursor: default;
    transition: transform 0.1s ease;
  }

  .compat-hidden-tests {
    display: none !important;
  }

  .layers-panel {
    position: absolute;
    top: 12px;
    right: 12px;
    width: 330px;
    max-width: calc(100vw - 24px);
    max-height: calc(100% - 24px);
    background: var(--bg-panel, rgba(18, 24, 36, 0.88));
    backdrop-filter: blur(12px);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 8px;
    z-index: 550;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
  }

  .layers-panel.hidden {
    display: none !important;
  }

  .panel-title {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--text-secondary, #8b949e);
  }

  .panel-title-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }

  .panel-subtabs {
    display: inline-flex;
    background: rgba(0, 0, 0, 0.35);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 6px;
    padding: 2px;
    gap: 2px;
  }

  .subtab-btn {
    background: transparent;
    border: none;
    color: var(--text-secondary, #8b949e);
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 4px;
    cursor: pointer;
    transition: all 0.15s ease;
    text-transform: none;
    letter-spacing: normal;
  }

  .subtab-btn:hover {
    color: var(--text-primary, #e6edf3);
    background: rgba(255, 255, 255, 0.06);
  }

  .subtab-btn.active {
    color: #ffffff;
    background: var(--accent-blue, #1f6feb);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  }

  .win-target-badge {
    font-size: 10px;
    font-weight: 600;
    text-transform: none;
    letter-spacing: normal;
    padding: 1px 6px;
    background: rgba(88, 166, 255, 0.15);
    border: 1px solid rgba(88, 166, 255, 0.35);
    border-radius: 4px;
    color: #79c0ff;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 140px;
  }

  .badge {
    background: rgba(56, 139, 253, 0.2);
    color: #79c0ff;
    padding: 1px 6px;
    border-radius: 10px;
    font-size: 11px;
  }

  .layers-manage-container {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .dataset-group-card {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 6px;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
    transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
  }

  .dataset-group-card.focused {
    border-color: rgba(88, 166, 255, 0.65);
    background: rgba(56, 139, 253, 0.08);
    box-shadow: inset 2px 0 0 var(--accent-blue, #58a6ff);
  }

  .dataset-group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 3px 4px;
    border-radius: 5px;
    cursor: pointer;
    user-select: none;
  }

  .dataset-group-header:hover {
    background: rgba(255, 255, 255, 0.05);
  }

  .dataset-group-title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }

  .dataset-group-focus-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: rgba(139, 148, 158, 0.45);
    transition: background 0.15s ease, box-shadow 0.15s ease;
  }

  .dataset-group-card.focused .dataset-group-focus-dot {
    background: #3fb950;
    box-shadow: 0 0 6px rgba(63, 185, 80, 0.75);
  }

  .dataset-group-name {
    font-size: 11px;
    font-weight: 700;
    color: var(--text-primary, #e6edf3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dataset-group-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .dataset-group-level-pill {
    font-size: 10px;
    font-weight: 600;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(88, 166, 255, 0.16);
    border: 1px solid rgba(88, 166, 255, 0.32);
    color: #79c0ff;
    white-space: nowrap;
  }

  .dataset-group-active-badge {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.3px;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(63, 185, 80, 0.18);
    border: 1px solid rgba(63, 185, 80, 0.45);
    color: #56d364;
  }

  .dataset-group-btn {
    background: transparent;
    border: 1px solid transparent;
    color: var(--text-secondary, #8b949e);
    font-size: 11px;
    line-height: 1;
    padding: 2px 4px;
    border-radius: 4px;
    cursor: pointer;
  }

  .dataset-group-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    color: var(--text-primary, #e6edf3);
  }

  .dataset-group-remove:hover {
    color: #ff7b72;
    background: rgba(248, 81, 73, 0.15);
  }

  .dataset-group-layers {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .basemap-group-divider {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    color: var(--text-secondary, #8b949e);
    margin-top: 2px;
    padding: 0 2px;
  }

  .basemap-group-divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--border-color, rgba(255, 255, 255, 0.1));
  }

  .stale-hidden-chip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 10px;
    background: rgba(248, 81, 73, 0.12);
    border: 1px solid rgba(248, 81, 73, 0.3);
    border-radius: 6px;
    font-size: 11px;
    color: #f85149;
  }

  .btn-unhide-stale {
    background: rgba(248, 81, 73, 0.2);
    border: 1px solid rgba(248, 81, 73, 0.4);
    color: #ff7b72;
    border-radius: 4px;
    padding: 1px 6px;
    font-size: 10px;
    cursor: pointer;
  }
</style>
