// app.svelte.js - Svelte 5 reactive global app state rune
import { createInitialAppState } from "./appCore.js";
import { appState } from "../../store/appState.js";

const AUTO_REFRESH_STORAGE_KEY = "micaps-auto-refresh";

function readPersistedAutoRefresh() {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(AUTO_REFRESH_STORAGE_KEY) === "true";
    }
  } catch {}
  return false;
}

const initialApp = createInitialAppState();
initialApp.autoRefresh = readPersistedAutoRefresh();
const rawApp = $state(initialApp);
appState.set("autoRefresh", initialApp.autoRefresh);

// Sync legacy appState -> reactive rawApp
for (const key of Object.keys(rawApp)) {
  appState.subscribe(key, (val) => {
    if (rawApp[key] !== val) {
      rawApp[key] = val;
    }
  });
}
appState.subscribe("layers", (layers) => {
  if (rawApp.layers && layers) {
    Object.assign(rawApp.layers, layers);
  }
});

// Proxy app so direct mutations (app.level = ...) also notify appState
export const app = new Proxy(rawApp, {
  set(target, prop, value) {
    target[prop] = value;
    if (typeof prop === "string") {
      appState.set(prop, value);
      if (prop === "autoRefresh") {
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, value ? "true" : "false");
          }
        } catch {}
      }
    }
    return true;
  },
  get(target, prop) {
    return target[prop];
  },
});

export function setAppField(key, value) {
  app[key] = value;
}

export function updateApp(patch) {
  for (const [k, v] of Object.entries(patch)) {
    app[k] = v;
  }
}

export function setAppLayer(layerName, visible) {
  if (app.layers) app.layers[layerName] = visible;
  appState.setLayer(layerName, visible);
}

export function getActiveHistoryDate() {
  return (app.historyMode && app.historyDate) ? app.historyDate : null;
}
