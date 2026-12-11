// pluginRegistryCore.js - Pure JS plugin state store (headless & Svelte-safe)

const listeners = new Set();

export const pluginCoreState = {
  plugins: [],
  runtimeStatus: {}, // { [pluginId]: { state: "idle"|"loading"|"active"|"disabled"|"error", error?: string } }
  panels: [],        // Array<{ key, pluginId, id, title, html, css, width, height, dock, onShadowReady, onClose }>
  pluginPresets: [], // Array<PresetGroupDef & { isPlugin: true, pluginId, _onLoad, _onUnload }>
  loading: false,
  proxyMode: "allowlist",
  allowLocal: true,
  error: null,
};

export function subscribePluginRegistry(cb) {
  if (typeof cb !== "function") return () => {};
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function notifyPluginRegistry() {
  for (const cb of listeners) {
    try {
      cb(pluginCoreState);
    } catch (e) {
      console.warn("[PluginRegistry] listener error:", e);
    }
  }
}

export function setDiscoveredPlugins(plugins, meta = {}) {
  pluginCoreState.plugins = Array.isArray(plugins) ? plugins : [];
  if (meta.proxyMode !== undefined) pluginCoreState.proxyMode = meta.proxyMode;
  if (meta.allowLocal !== undefined) pluginCoreState.allowLocal = Boolean(meta.allowLocal);
  notifyPluginRegistry();
}

export function setPluginRuntimeStatus(pluginId, status) {
  pluginCoreState.runtimeStatus = {
    ...pluginCoreState.runtimeStatus,
    [pluginId]: status,
  };
  notifyPluginRegistry();
}

export function registerPluginPresetDef(presetDef) {
  const next = pluginCoreState.pluginPresets.filter((p) => p.id !== presetDef.id);
  next.push(presetDef);
  pluginCoreState.pluginPresets = next;
  notifyPluginRegistry();
}

export function unregisterPluginPresetDef(presetId) {
  const next = pluginCoreState.pluginPresets.filter((p) => p.id !== presetId);
  if (next.length !== pluginCoreState.pluginPresets.length) {
    pluginCoreState.pluginPresets = next;
    notifyPluginRegistry();
  }
}

export function unregisterAllPresetsForPlugin(pluginId) {
  const next = pluginCoreState.pluginPresets.filter((p) => p.pluginId !== pluginId);
  if (next.length !== pluginCoreState.pluginPresets.length) {
    pluginCoreState.pluginPresets = next;
    notifyPluginRegistry();
  }
}

export function getPluginPresets() {
  return pluginCoreState.pluginPresets;
}

export function getPluginPresetById(id) {
  return pluginCoreState.pluginPresets.find((p) => p.id === id) || null;
}

export function upsertPluginPanel(panelDef) {
  const idx = pluginCoreState.panels.findIndex((p) => p.key === panelDef.key);
  if (idx >= 0) {
    const next = [...pluginCoreState.panels];
    next[idx] = { ...next[idx], ...panelDef };
    pluginCoreState.panels = next;
  } else {
    pluginCoreState.panels = [...pluginCoreState.panels, panelDef];
  }
  notifyPluginRegistry();
}

export function removePluginPanel(key) {
  const next = pluginCoreState.panels.filter((p) => p.key !== key);
  if (next.length !== pluginCoreState.panels.length) {
    pluginCoreState.panels = next;
    notifyPluginRegistry();
  }
}

export function removeAllPanelsForPlugin(pluginId) {
  const next = pluginCoreState.panels.filter((p) => p.pluginId !== pluginId);
  if (next.length !== pluginCoreState.panels.length) {
    pluginCoreState.panels = next;
    notifyPluginRegistry();
  }
}

export function resetPluginRegistryForTests() {
  pluginCoreState.plugins = [];
  pluginCoreState.runtimeStatus = {};
  pluginCoreState.panels = [];
  pluginCoreState.pluginPresets = [];
  pluginCoreState.loading = false;
  pluginCoreState.error = null;
  notifyPluginRegistry();
}
