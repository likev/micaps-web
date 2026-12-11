<script>
  import { pluginState } from "../plugins/pluginRegistry.svelte.js";
  import { togglePlugin, reloadPlugins, openPluginPanel } from "../plugins/pluginHost.js";
  import { getGlobalLocale } from "../lib/stores/i18n.svelte.js";

  let { open = $bindable(false), onClose = null } = $props();

  let busyId = $state(null);
  let reloading = $state(false);
  let actionError = $state(null);

  let locale = $derived(getGlobalLocale());
  let isZh = $derived(locale === "zh");

  function closeModal() {
    open = false;
    onClose?.();
  }

  function handleKeydown(e) {
    if (e.key === "Escape" && open) {
      closeModal();
    }
  }

  async function handleToggle(plugin) {
    busyId = plugin.id;
    actionError = null;
    try {
      await togglePlugin(plugin.id, !plugin.enabled);
    } catch (err) {
      actionError = err?.message || String(err);
    } finally {
      busyId = null;
    }
  }

  async function handleReloadAll() {
    reloading = true;
    actionError = null;
    try {
      await reloadPlugins();
    } catch (err) {
      actionError = err?.message || String(err);
    } finally {
      reloading = false;
    }
  }

  async function handleOpenPanel(plugin) {
    await openPluginPanel(plugin.id);
    closeModal();
  }

  function getStatusInfo(plugin) {
    const st = pluginState.runtimeStatus[plugin.id];
    if (plugin.error || st?.state === "error") {
      return { cls: "err", label: isZh ? "错误" : "Error", err: plugin.error || st?.error };
    }
    if (!plugin.enabled || st?.state === "disabled") {
      return { cls: "off", label: isZh ? "已禁用" : "Disabled", err: null };
    }
    if (st?.state === "loading") {
      return { cls: "loading", label: isZh ? "加载中" : "Loading", err: null };
    }
    if (st?.state === "active") {
      return { cls: "ok", label: isZh ? "运行中" : "Active", err: null };
    }
    return { cls: "off", label: isZh ? "就绪" : "Ready", err: null };
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
  <div
    class="plugin-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={isZh ? "插件管理" : "Plugin Manager"}
    tabindex="-1"
    onclick={(e) => { if (e.target === e.currentTarget) closeModal(); }}
  >
    <div class="plugin-modal-card">
      <header class="plugin-modal-header">
        <div class="plugin-modal-title-row">
          <span class="plugin-modal-icon" aria-hidden="true">🧩</span>
          <h2>{isZh ? "插件管理" : "Plugins"}</h2>
          <span class="plugin-dir-chip" title="Server plugin directory">server/plugins/</span>
        </div>
        <div class="plugin-modal-actions">
          <button
            type="button"
            class="btn-plugin-reload"
            disabled={reloading || pluginState.loading}
            onclick={handleReloadAll}
            title={isZh ? "重新扫描并加载 server/plugins/" : "Rescan and reload server/plugins/"}
          >
            ↻ {reloading ? (isZh ? "刷新中..." : "Reloading...") : (isZh ? "重新加载" : "Reload")}
          </button>
          <button
            type="button"
            class="btn-plugin-close"
            onclick={closeModal}
            aria-label="Close Plugin Manager"
          >✕</button>
        </div>
      </header>

      {#if actionError || pluginState.error}
        <div class="plugin-banner-error" role="alert">
          {actionError || pluginState.error}
        </div>
      {/if}

      <div class="plugin-modal-body">
        {#if pluginState.plugins.length === 0}
          <div class="plugin-empty">
            <p class="plugin-empty-title">
              {isZh ? "未在 server/plugins/ 中发现插件" : "No plugins found in server/plugins/"}
            </p>
            <p class="plugin-empty-hint">
              {isZh
                ? "在 server/plugins/<id>/ 下放入 plugin.json 和 index.js 后点击“重新加载”即可启用。"
                : "Drop a folder with plugin.json and index.js into server/plugins/<id>/, then click Reload."}
            </p>
          </div>
        {:else}
          <div class="plugin-list">
            {#each pluginState.plugins as plugin (plugin.id)}
              {@const m = plugin.manifest}
              {@const status = getStatusInfo(plugin)}
              {@const displayName = (isZh && m?.name_zh) ? m.name_zh : (m?.name || plugin.id)}
              {@const displayDesc = (isZh && m?.description_zh) ? m.description_zh : (m?.description || "")}
              <article class="plugin-card" class:disabled={!plugin.enabled}>
                <div class="plugin-card-top">
                  <div class="plugin-card-meta">
                    <span class="plugin-card-icon">{m?.icon || "🧩"}</span>
                    <div class="plugin-card-titles">
                      <div class="plugin-card-name-row">
                        <span class="plugin-card-name">{displayName}</span>
                        <span class="plugin-card-ver">v{m?.version || "0.1.0"}</span>
                        <span class="plugin-status-pill {status.cls}">{status.label}</span>
                      </div>
                      <div class="plugin-card-id">{plugin.id}</div>
                    </div>
                  </div>
                  <div class="plugin-card-controls">
                    {#if plugin.enabled && !status.err && m?.panel?.html}
                      <button
                        type="button"
                        class="btn-plugin-open"
                        onclick={() => handleOpenPanel(plugin)}
                      >
                        {isZh ? "打开面板" : "Open Panel"}
                      </button>
                    {/if}
                    <label class="plugin-switch" title={plugin.enabled ? (isZh ? "禁用插件" : "Disable plugin") : (isZh ? "启用插件" : "Enable plugin")}>
                      <input
                        type="checkbox"
                        checked={plugin.enabled}
                        disabled={busyId === plugin.id || Boolean(plugin.error)}
                        onchange={() => handleToggle(plugin)}
                      />
                      <span class="plugin-switch-slider"></span>
                    </label>
                  </div>
                </div>

                {#if displayDesc}
                  <p class="plugin-card-desc">{displayDesc}</p>
                {/if}

                {#if m?.permissions && ((m.permissions.network && m.permissions.network.length > 0) || m.permissions.localFiles || m.permissions.micapsApi)}
                  <div class="plugin-perms">
                    {#if m.permissions.localFiles}
                      <span class="perm-chip">📁 data/</span>
                    {/if}
                    {#if m.permissions.micapsApi}
                      <span class="perm-chip">🛰 MICAPS API</span>
                    {/if}
                    {#each (m.permissions.network || []) as host}
                      <span class="perm-chip">🌐 {host}</span>
                    {/each}
                  </div>
                {/if}

                {#if status.err}
                  <div class="plugin-card-error">{status.err}</div>
                {/if}
              </article>
            {/each}
          </div>
        {/if}
      </div>

      <footer class="plugin-modal-footer">
        <span class="plugin-footer-meta">
          {isZh ? "代理策略" : "Proxy"}: <code>{pluginState.proxyMode}</code>
          · {isZh ? "本地/局域网" : "Local/LAN"}: <code>{pluginState.allowLocal ? "ON" : "OFF"}</code>
        </span>
      </footer>
    </div>
  </div>
{/if}

<style>
  .plugin-modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.58);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1200;
    padding: 16px;
  }

  .plugin-modal-card {
    width: min(640px, 100%);
    max-height: min(78vh, 680px);
    display: flex;
    flex-direction: column;
    background: var(--bg-panel, #161b22);
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.16));
    border-radius: 12px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    color: var(--text-primary, #e6edf3);
    overflow: hidden;
  }

  .plugin-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 18px;
    border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
  }

  .plugin-modal-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .plugin-modal-title-row h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }

  .plugin-dir-chip {
    font-size: 11px;
    font-family: var(--font-mono, monospace);
    padding: 2px 7px;
    border-radius: 6px;
    background: rgba(88, 166, 255, 0.14);
    color: var(--accent-blue, #58a6ff);
  }

  .plugin-modal-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .btn-plugin-reload {
    padding: 5px 11px;
    border-radius: 6px;
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.18));
    background: var(--bg-card, rgba(255, 255, 255, 0.06));
    color: var(--text-primary, #e6edf3);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-plugin-reload:hover:not(:disabled) {
    border-color: var(--accent-blue, #58a6ff);
  }

  .btn-plugin-close {
    background: transparent;
    border: none;
    color: var(--text-secondary, #8b949e);
    font-size: 15px;
    cursor: pointer;
    padding: 4px 8px;
    border-radius: 6px;
  }

  .btn-plugin-close:hover {
    color: var(--text-primary, #fff);
    background: rgba(255, 255, 255, 0.08);
  }

  .plugin-banner-error {
    padding: 8px 18px;
    background: rgba(248, 81, 73, 0.16);
    color: #ff7b72;
    font-size: 12px;
    border-bottom: 1px solid rgba(248, 81, 73, 0.35);
  }

  .plugin-modal-body {
    flex: 1;
    overflow: auto;
    padding: 14px 18px;
  }

  .plugin-empty {
    text-align: center;
    padding: 32px 16px;
    color: var(--text-secondary, #8b949e);
  }

  .plugin-empty-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--text-primary, #e6edf3);
    margin: 0 0 6px;
  }

  .plugin-empty-hint {
    font-size: 12px;
    margin: 0;
  }

  .plugin-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .plugin-card {
    padding: 12px 14px;
    border-radius: 8px;
    border: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    background: var(--bg-card, rgba(255, 255, 255, 0.03));
  }

  .plugin-card.disabled {
    opacity: 0.72;
  }

  .plugin-card-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .plugin-card-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .plugin-card-icon {
    font-size: 20px;
    line-height: 1;
  }

  .plugin-card-name-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .plugin-card-name {
    font-size: 14px;
    font-weight: 600;
  }

  .plugin-card-ver {
    font-size: 11px;
    color: var(--text-secondary, #8b949e);
    font-family: var(--font-mono, monospace);
  }

  .plugin-card-id {
    font-size: 11px;
    color: var(--text-secondary, #8b949e);
    font-family: var(--font-mono, monospace);
  }

  .plugin-status-pill {
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
    text-transform: uppercase;
  }

  .plugin-status-pill.ok {
    background: rgba(63, 185, 80, 0.18);
    color: #3fb950;
  }

  .plugin-status-pill.off {
    background: rgba(139, 148, 158, 0.2);
    color: var(--text-secondary, #8b949e);
  }

  .plugin-status-pill.loading {
    background: rgba(88, 166, 255, 0.18);
    color: #58a6ff;
  }

  .plugin-status-pill.err {
    background: rgba(248, 81, 73, 0.18);
    color: #ff7b72;
  }

  .plugin-card-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .btn-plugin-open {
    padding: 4px 9px;
    border-radius: 6px;
    border: 1px solid var(--accent-blue, #58a6ff);
    background: rgba(88, 166, 255, 0.14);
    color: var(--accent-blue, #58a6ff);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-plugin-open:hover {
    background: rgba(88, 166, 255, 0.24);
  }

  .plugin-switch {
    position: relative;
    display: inline-block;
    width: 34px;
    height: 18px;
    cursor: pointer;
  }

  .plugin-switch input {
    opacity: 0;
    width: 0;
    height: 0;
  }

  .plugin-switch-slider {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: rgba(139, 148, 158, 0.35);
    transition: background 0.15s ease;
  }

  .plugin-switch-slider::before {
    content: "";
    position: absolute;
    width: 14px;
    height: 14px;
    left: 2px;
    top: 2px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s ease;
  }

  .plugin-switch input:checked + .plugin-switch-slider {
    background: #238636;
  }

  .plugin-switch input:checked + .plugin-switch-slider::before {
    transform: translateX(16px);
  }

  .plugin-card-desc {
    margin: 8px 0 0;
    font-size: 12px;
    color: var(--text-secondary, #9ba4b0);
    line-height: 1.45;
  }

  .plugin-perms {
    margin-top: 8px;
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .perm-chip {
    font-size: 10px;
    font-family: var(--font-mono, monospace);
    padding: 2px 6px;
    border-radius: 4px;
    background: rgba(148, 163, 184, 0.12);
    color: var(--text-secondary, #9ba4b0);
  }

  .plugin-card-error {
    margin-top: 8px;
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(248, 81, 73, 0.14);
    color: #ff7b72;
    font-size: 11px;
    font-family: var(--font-mono, monospace);
  }

  .plugin-modal-footer {
    padding: 10px 18px;
    border-top: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
    font-size: 11px;
    color: var(--text-secondary, #8b949e);
    display: flex;
    justify-content: space-between;
  }
</style>
