<script>
  import { onMount, onDestroy } from "svelte";
  import { ui } from "../lib/stores/ui.svelte.js";
  import {
    buildLegendItems,
    acquireSvelteLegendOwner,
    releaseSvelteLegendOwner,
  } from "../lib/stores/legendCore.js";
  import { legends, syncLegendState } from "../lib/stores/legend.svelte.js";
  import { t, getGlobalLocale } from "../lib/stores/i18n.svelte.js";

  let { winId = "default", perWindow = false, disabled = false, fallbackWinIds = [] } = $props();

  onMount(() => {
    // Claim #legend-panel ownership (ref-counted across global + per-window instances)
    // so legacy direct-DOM writes stand down while any Svelte Legend is mounted.
    acquireSvelteLegendOwner();
    try { syncLegendState(winId); } catch {}
  });
  onDestroy(() => {
    releaseSvelteLegendOwner();
  });

  // Reactive trigger on legends store mutations and locale.
  // In shared auto-alloc split modes (e.g. split-model), if the focused pane
  // currently has no data (empty legend), fall back to the contrast initiator
  // or first sibling pane with a valid legend so the legend bar does not vanish.
  let items = $derived.by(() => {
    const _ = legends[winId];
    const _loc = getGlobalLocale();
    const primary = buildLegendItems(winId);
    if (primary && primary.length > 0) return primary;
    if (Array.isArray(fallbackWinIds) && fallbackWinIds.length > 0) {
      for (const fid of fallbackWinIds) {
        if (!fid || fid === winId) continue;
        const _f = legends[fid];
        const fb = buildLegendItems(fid);
        if (fb && fb.length > 0) return fb;
      }
    }
    return primary;
  });
</script>

{#if disabled}
  <!-- per-window legends are rendered inside each window (unshared split) -->
{:else if !ui.configOpen && items && items.length > 0}
  <div id={perWindow ? `legend-panel-${winId}` : "legend-panel"} class="legend-panel" role="region" aria-label={t("legend.title")}>
    {#each items as item (item.key || item.layerId || item.element)}
      <div class="legend-item">
        <div class="legend-header">
          <div class="legend-title-group">
            <span class="legend-title">{item.displayTitle}</span>
            {#if item.timeBadge}
              <span
                class="legend-time-badge"
                class:status-desync={item.isDesync}
                class:status-soft-stale={item.status === "soft-stale"}
                class:status-hard-stale={item.isHardStale}
                title="{item.statusText}: {item.resolvedTimeZ} ({item.ageStr})"
              >
                <span class="legend-status-dot" style:color={item.statusColor}>{item.statusIcon}</span>
                <span class="legend-time-text">{item.timeBadge}</span>
              </span>
            {/if}
            {#if item.lightingCompensated}
              <span class="legend-lighting-badge" title="Solar Lighting Compensation Active (Normalizes sun-angle & slant-path cloud/vapor colors)">
                <span class="lighting-badge-icon" aria-hidden="true">☀</span> SZA
              </span>
            {/if}
          </div>
          <span class="legend-unit">{item.unit ? `(${item.unit})` : ""}</span>
        </div>
        <div class="legend-bar-container">
          <div
            class="legend-bar"
            role="img"
            aria-label="{item.element} color scale {item.zMin ?? ''} to {item.zMax ?? ''} {item.unit}"
            style:background={item.steppedGradient || item.gradient || "rgba(255,255,255,0.08)"}
          ></div>
        </div>
        {#if item.ticks && item.ticks.length > 0}
          <div class="legend-ticks-container" aria-hidden="true">
            {#each item.ticks as tick}
              <div
                class="legend-tick"
                class:tick-first={tick.isFirst}
                class:tick-last={tick.isLast}
                style:left="{tick.percent}%"
                title="{tick.value}{item.unit ? ` ${item.unit}` : ''}"
              >
                <div class="legend-tick-mark"></div>
                {#if tick.showLabel !== false}
                  <span class="tick-label">{tick.label}</span>
                {/if}
              </div>
            {/each}
          </div>
        {:else}
          <div class="legend-ticks">
            {#each item.tickLabels as tick}
              <span>{tick}</span>
            {/each}
          </div>
        {/if}
      </div>
    {/each}
  </div>
{:else if !perWindow}
  <div id="legend-panel" class="legend-panel hidden"></div>
{/if}

<style>
  .legend-panel {
    position: absolute;
    bottom: 16px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--bg-panel, rgba(18, 24, 36, 0.88));
    backdrop-filter: blur(12px);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    border-radius: 6px;
    padding: 8px 12px;
    z-index: 500;
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    gap: 16px;
    font-size: 11px;
    font-family: var(--font-mono, monospace);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
    /* left:50% shrinks the available width to half the viewport; size to content instead */
    width: max-content;
    min-width: 380px;
    max-width: min(90%, 720px);
    max-height: 120px;
    overflow: auto;
  }

  .legend-panel.hidden,
  .legend-panel:empty {
    display: none;
  }

  .legend-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 360px;
    flex: 1 1 360px;
  }

  .legend-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-weight: 600;
    font-size: 11px;
    color: var(--text-primary, #e6edf3);
    gap: 8px;
  }

  .legend-title-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .legend-time-badge {
    font-size: 9.5px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.07);
    color: var(--text-secondary, #8b949e);
    font-weight: 500;
    white-space: nowrap;
    line-height: 1.3;
    border: 1px solid transparent;
  }

  .legend-time-badge.status-desync {
    background: rgba(56, 139, 253, 0.15);
    border-color: rgba(56, 139, 253, 0.45);
    color: #79c0ff;
  }

  .legend-time-badge.status-soft-stale {
    background: rgba(210, 153, 34, 0.15);
    border-color: rgba(210, 153, 34, 0.35);
    color: #e3b341;
  }

  .legend-time-badge.status-hard-stale {
    background: rgba(248, 81, 73, 0.18);
    border-color: rgba(248, 81, 73, 0.45);
    color: #ff7b72;
  }

  .legend-status-dot {
    font-size: 8px;
    line-height: 1;
  }

  .legend-bar-container {
    position: relative;
    width: 100%;
  }

  .legend-bar {
    height: 10px;
    width: 100%;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.15);
  }

  .legend-ticks-container {
    position: relative;
    width: 100%;
    height: 16px;
    margin-top: 1px;
  }

  .legend-tick {
    position: absolute;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    pointer-events: auto;
    white-space: nowrap;
    font-size: 9.5px;
    color: var(--text-secondary, #8b949e);
    line-height: 1;
  }

  .legend-tick.tick-first {
    transform: translateX(0);
    align-items: flex-start;
  }

  .legend-tick.tick-last {
    transform: translateX(-100%);
    align-items: flex-end;
  }

  .legend-tick-mark {
    width: 1px;
    height: 3px;
    background: rgba(255, 255, 255, 0.45);
    margin-bottom: 2px;
  }

  .tick-label {
    font-size: 9.5px;
    user-select: none;
  }

  .legend-ticks {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--text-secondary, #8b949e);
  }

  .legend-lighting-badge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 5px;
    border-radius: 3px;
    background: rgba(210, 153, 34, 0.2);
    border: 1px solid #d29922;
    color: #e3b341;
    font-size: 9px;
    font-weight: 700;
    font-family: var(--font-mono, monospace);
  }

  .lighting-badge-icon {
    font-size: 9.5px;
  }
</style>
