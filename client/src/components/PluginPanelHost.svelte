<script>
  import { pluginState } from "../plugins/pluginRegistry.svelte.js";
  import { getGlobalTheme } from "../lib/stores/theme.svelte.js";

  let currentTheme = $derived(getGlobalTheme());

  let positions = $state({});
  let dragState = null;

  function getPos(key, idx) {
    if (positions[key]) return positions[key];
    return {
      right: 18 + (idx % 4) * 24,
      top: 92 + (idx % 4) * 28,
    };
  }

  function startDrag(e, panel, idx) {
    if (e.button !== 0) return;
    const panelEl = e.currentTarget?.closest?.(".plugin-floating-panel");
    if (!panelEl) return;
    const rect = panelEl.getBoundingClientRect();
    dragState = {
      key: panel.key,
      startX: e.clientX,
      startY: e.clientY,
      origRight: Math.max(8, window.innerWidth - rect.right),
      origTop: Math.max(84, rect.top),
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopDrag);
  }

  function onPointerMove(e) {
    if (!dragState) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    positions = {
      ...positions,
      [dragState.key]: {
        right: Math.max(8, Math.min(window.innerWidth - 180, dragState.origRight - dx)),
        top: Math.max(84, Math.min(window.innerHeight - 100, dragState.origTop + dy)),
      },
    };
  }

  function stopDrag() {
    dragState = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", stopDrag);
  }

  // Svelte action: mounts plugin HTML + CSS inside an isolated Shadow DOM root
  function shadowHost(node, panel) {
    let shadow = node.shadowRoot || node.attachShadow({ mode: "open" });

    function render(p) {
      shadow.innerHTML = "";
      const baseStyle = document.createElement("style");
      baseStyle.textContent = `
        :host {
          display: block;
          width: 100%;
          height: 100%;
          box-sizing: border-box;
          color: var(--text-primary, #e6edf3);
          font-family: system-ui, -apple-system, sans-serif;
          font-size: 13px;
        }
        *, *::before, *::after { box-sizing: border-box; }
      `;
      shadow.appendChild(baseStyle);

      if (p.css) {
        const pluginStyle = document.createElement("style");
        pluginStyle.textContent = p.css;
        shadow.appendChild(pluginStyle);
      }

      const container = document.createElement("div");
      container.className = "plugin-shadow-content";
      container.innerHTML = p.html || "";
      shadow.appendChild(container);

      p.onShadowReady?.(shadow);
    }

    render(panel);

    return {
      update(nextPanel) {
        if (nextPanel.html !== panel.html || nextPanel.css !== panel.css) {
          panel = nextPanel;
          render(nextPanel);
        }
      },
    };
  }
</script>

{#if pluginState.panels.length > 0}
  <div class="plugin-panels-layer" aria-label="Plugin Panels">
    {#each pluginState.panels as panel, idx (panel.key)}
      {@const pos = getPos(panel.key, idx)}
      <section
        class="plugin-floating-panel"
        style:top="{pos.top}px"
        style:right="{pos.right}px"
        style:width="{panel.width || 340}px"
        style:max-height="min(calc(100vh - 165px), {Math.max(220, panel.height || 420)}px)"
        data-plugin-id={panel.pluginId}
        data-theme={currentTheme}
      >
        <header
          class="plugin-panel-header"
          role="presentation"
          onpointerdown={(e) => startDrag(e, panel, idx)}
        >
          <span class="plugin-panel-title">
            <span class="plugin-panel-icon" aria-hidden="true">{panel.icon || "🧩"}</span>
            <span class="plugin-panel-title-text">{panel.title}</span>
          </span>
          <button
            type="button"
            class="plugin-panel-close"
            title="Close"
            aria-label="Close plugin panel"
            onpointerdown={(e) => e.stopPropagation()}
            onclick={() => panel.onClose?.()}
          >✕</button>
        </header>
        <div class="plugin-panel-body" use:shadowHost={panel}></div>
      </section>
    {/each}
  </div>
{/if}

<style>
  .plugin-panels-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 680;
  }

  .plugin-floating-panel {
    position: fixed;
    display: flex;
    flex-direction: column;
    pointer-events: auto;
    background: var(--bg-panel, rgba(18, 24, 36, 0.94));
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.16));
    border-radius: 10px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    overflow: hidden;
    min-width: 240px;
  }

  .plugin-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    cursor: grab;
    user-select: none;
    background: color-mix(in srgb, var(--bg-card, #161b22) 70%, transparent);
  }

  .plugin-panel-header:active {
    cursor: grabbing;
  }

  .plugin-panel-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary, #e6edf3);
    overflow: hidden;
  }

  .plugin-panel-title-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .plugin-panel-close {
    background: transparent;
    border: none;
    color: var(--text-secondary, #8b949e);
    font-size: 13px;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 4px;
    line-height: 1;
  }

  .plugin-panel-close:hover {
    color: var(--text-primary, #ffffff);
    background: rgba(255, 255, 255, 0.1);
  }

  .plugin-panel-body {
    flex: 1;
    min-height: 80px;
    overflow: auto;
  }
</style>
