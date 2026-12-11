// pluginRegistry.svelte.js - Svelte 5 reactive mirror of pluginRegistryCore
import { pluginCoreState, subscribePluginRegistry } from "./pluginRegistryCore.js";

export const pluginState = $state({
  plugins: [],
  runtimeStatus: {},
  panels: [],
  pluginPresets: [],
  loading: false,
  proxyMode: "allowlist",
  allowLocal: true,
  error: null,
});

function syncFromCore() {
  pluginState.plugins = [...pluginCoreState.plugins];
  pluginState.runtimeStatus = { ...pluginCoreState.runtimeStatus };
  pluginState.panels = [...pluginCoreState.panels];
  pluginState.pluginPresets = [...pluginCoreState.pluginPresets];
  pluginState.loading = pluginCoreState.loading;
  pluginState.proxyMode = pluginCoreState.proxyMode;
  pluginState.allowLocal = pluginCoreState.allowLocal;
  pluginState.error = pluginCoreState.error;
}

subscribePluginRegistry(syncFromCore);
syncFromCore();

export { pluginCoreState };
