# MICAPS-Web Plugin Subsystem Design

**Status:** Proposed Design  
**Target Directory:** `server/plugins/`  
**Scope:** Go backend (`server/`) + Svelte 5 / MapLibre client (`client/`)

---

## 1. Goals & Non-Goals

### Goals
1. **Zero-build plugin authoring**: Users drop a folder containing plain **JavaScript (ES Module), HTML, and CSS** into `server/plugins/<plugin-id>/` and reload — no bundler, Node toolchain, or Go recompile required.
2. **Load data from both Internet & Local Servers**:
   - External public APIs (e.g., Open-Meteo, RainViewer, NOAA, typhoon feeds, WMS/XYZ tiles, GeoJSON/CSV APIs).
   - Local / intranet services (e.g., local Python FastAPI/Flask AI-NWP server at `http://127.0.0.1:5000`, internal hospital/met-bureau REST APIs, or static data files placed inside `server/plugins/<id>/data/`).
   - Optional read access to MICAPS-Web's own `/api/*` catalog & grid endpoints for data fusion.
3. **First-class MICAPS-Web integration**:
   - Plugins can render onto the active/split MapLibre map via high-level APIs (`GeoJSON`, `Grid` reusing MICAPS-Web's contour/raster/wind/legend pipeline, `ImageOverlay`, `XYZ/WMS Raster Tiles`, `Stations`).
   - Plugins can register entries in the **Dataset Preset Menu**, **Layers Panel** (eye toggle, opacity, remove, Replace/Overlay mode), **Legend**, **Timeline**, and **NavBar / Floating UI Panels** using plain HTML/CSS.
4. **Fault & style isolation**:
   - A broken or slow plugin must never crash or block MICAPS-Web startup.
   - Plugin CSS must never bleed into MICAPS-Web themes (Obsidian Dark, Light, Brutalism).
   - Deactivating or reloading a plugin automatically cleans up all its map layers, DOM panels, presets, and event listeners.
5. **Safe CORS bypass & network guardrails**:
   - Server-side HTTP proxy gated by per-plugin `permissions.network` allowlists in `plugin.json`, protecting against SSRF/path traversal while supporting local & internet endpoints cleanly.

### Non-Goals (v1)
- Running arbitrary server-side binaries/scripts (Python/Go/WASM) inside `micaps-server` (users run their own local server process and connect via HTTP, keeping `micaps-server` a safe single binary).
- Multi-tenant untrusted marketplace sandboxing (MICAPS-Web is a self-hosted / workstation deployment; trust boundary is the operator controlling `server/plugins/`).

---

## 2. Architecture Overview

```mermaid
flowchart LR
    subgraph Disk ["server/plugins/"]
        M["&lt;id&gt;/plugin.json"]
        JS["&lt;id&gt;/index.js"]
        UI["&lt;id&gt;/panel.html + style.css"]
        DATA["&lt;id&gt;/data/* (optional)"]
    end

    subgraph GoServer ["Go Backend (server/handler/plugin_handler.go)"]
        DISC["GET /api/plugins\nPOST /api/plugins/reload\nPOST /api/plugins/{id}/toggle"]
        STATIC["GET /plugins/{id}/*\nGET /plugins/_sdk/bridge.js"]
        FILES["GET /api/plugins/{id}/files"]
        PROXY["ANY /api/plugins/{id}/proxy\n(Allowlist + Timeout + Cap)"]
    end

    subgraph External ["Data Sources"]
        INET["Internet APIs\n(HTTPS JSON / GeoJSON / Tiles / GRIB-JSON)"]
        LOCAL["Local / LAN Server\n(127.0.0.1:5000, intranet REST)"]
    end

    subgraph Client ["Web Client (client/src/plugins/)"]
        REG["pluginRegistry.svelte.js"]
        HOST["pluginHost.js\n(lifecycle + auto-cleanup)"]
        CTX["pluginContext.js\n(ctx API facade)"]
        PANEL["PluginPanelHost.svelte\n(Shadow DOM or Sandboxed Iframe)"]
        MGR["PluginManagerModal.svelte"]
    end

    subgraph Core ["MICAPS-Web Core"]
        MAP["MapLibre Maps & Layers\n(contour/raster/wind/geojson/tiles)"]
        PRESET["PresetMenu + LayersPanel + Legend"]
        TL["TimeSlider + LevelController"]
    end

    Disk --> GoServer
    PROXY --> INET
    PROXY --> LOCAL
    DISC --> REG
    STATIC --> HOST
    HOST --> CTX
    CTX --> PROXY
    CTX --> FILES
    CTX --> MAP
    CTX --> PRESET
    CTX --> TL
    CTX --> PANEL
    REG --> MGR
```

---

## 3. Plugin Directory Layout & Manifest (`plugin.json`)

### 3.1 Directory Structure

Default root: `server/plugins/` (resolved relative to working directory and executable directory, overridable via `-plugins-dir <path>` CLI flag or `MICAPS_PLUGINS_DIR` env var in `server/config/config.go`).

```text
server/plugins/
├── .state.json                     # Auto-managed enabled/disabled overrides
├── typhoon-live/                   # Example 1: Internet GeoJSON + custom HTML/CSS panel
│   ├── plugin.json                 # Required manifest
│   ├── index.js                    # ES module entry point
│   ├── panel.html                  # Optional UI markup
│   ├── style.css                   # Optional scoped styles
│   └── assets/
│       └── icon.svg
└── local-ai-rain/                  # Example 2: Local Python server + native grid/contour preset
    ├── plugin.json
    ├── index.js
    └── data/                       # Optional local static files
        └── sample_grid.json
```

Folders starting with `.` or `_` (e.g. `_example-*`, `_shared`) are ignored by auto-activation (or marked `enabledByDefault: false` in manifest).

### 3.2 Manifest Schema (`plugin.json`)

```json
{
  "manifestVersion": 1,
  "id": "typhoon-live",
  "name": "Live Typhoon Tracks",
  "name_zh": "实时台风路径",
  "version": "1.0.0",
  "description": "Loads active Western Pacific typhoon tracks from internet API.",
  "description_zh": "从互联网接口加载西北太平洋实时台风路径。",
  "author": "Forecaster",
  "icon": "🌀",

  "runtime": "module",
  "entry": "index.js",
  "panel": {
    "html": "panel.html",
    "css": "style.css",
    "title": "Typhoon Tracker",
    "title_zh": "台风追踪",
    "dock": "floating",
    "defaultOpen": false,
    "width": 320,
    "height": 420
  },

  "enabledByDefault": true,

  "permissions": {
    "network": [
      "https://typhoon.nmc.cn/*",
      "https://api.open-meteo.com/*",
      "http://127.0.0.1:5000/*"
    ],
    "localFiles": false,
    "micapsApi": false
  },

  "contributes": {
    "presets": [
      {
        "id": "plugin-typhoon-live",
        "name": "Live Typhoon Tracks",
        "name_zh": "实时台风路径",
        "category": "Plugins",
        "category_zh": "插件数据源",
        "hasLevel": false,
        "isObservation": true
      }
    ],
    "menuItems": [
      {
        "id": "open-panel",
        "label": "Typhoon Tracker",
        "label_zh": "台风追踪面板",
        "icon": "🌀"
      }
    ]
  },

  "settings": {
    "apiBaseUrl": {
      "type": "string",
      "label": "API Base URL",
      "default": "http://127.0.0.1:5000"
    },
    "refreshMinutes": {
      "type": "number",
      "label": "Auto-Refresh (min)",
      "default": 15
    }
  }
}
```

#### Field Rules
- `id`: Required, `^[a-z0-9][a-z0-9_-]{1,47}$`, must match the folder name (prevents ambiguity and path tricks).
- `runtime`:
  - `"module"` *(default)*: Native ES module loaded via `import("/plugins/<id>/<entry>?v=<hash>")`. Direct access to `PluginContext` and Shadow DOM HTML/CSS panel mounting.
  - `"iframe"`: Standalone HTML page (`panel.html` + arbitrary `<script>` / `<link>`) rendered in `<iframe sandbox="allow-scripts allow-forms">` communicating with the host via `/plugins/_sdk/bridge.js` (`window.MICAPSPlugin` over `postMessage`).
- `permissions.network`: List of URL glob patterns allowed through `/api/plugins/{id}/proxy` (e.g. `"https://api.open-meteo.com/*"`, `"http://localhost:8000/*"`, `"http://192.168.1.*:*/api/*"`).
- `permissions.localFiles`: Enables `GET /api/plugins/{id}/files` listing for `server/plugins/<id>/data/`.
- `permissions.micapsApi`: Allows plugin to query MICAPS-Web's built-in `/api/catalog/*` and `/api/data/*` helpers via `ctx.micaps`.

---

## 4. Go Backend Design (`server/`)

### 4.1 Config Additions (`server/config/config.go`)

Add fields to `config.Config`:
- `PluginsDir string` — CLI flag `-plugins-dir` (default: auto-resolved `plugins`, `./server/plugins`, or `<exeDir>/plugins`).
- `PluginProxyMode string` — CLI flag `-plugin-proxy` (`"allowlist"` default | `"disabled"` | `"open"`).
- `PluginAllowLocal bool` — CLI flag `-plugin-allow-local` (default `true` — permits `127.0.0.1`, `localhost`, and RFC1918 LAN hosts when listed in `permissions.network`).

### 4.2 HTTP Endpoints (`server/handler/plugin_handler.go`)

Registered in `server/cmd/main.go` before the SPA fallback:

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/plugins` | Returns JSON registry of all discovered plugins under `server/plugins/`, their validated manifests, `enabled` status, `versionHash` (derived from file mtimes for cache busting), and any manifest validation errors. |
| `POST` | `/api/plugins/reload` | Re-scans `server/plugins/` on disk immediately (hot discovery without restarting `micaps-server`). |
| `POST` | `/api/plugins/{id}/toggle` | Body `{"enabled": true\|false}`. Persists override into `server/plugins/.state.json`. |
| `GET` | `/plugins/{id}/*` | Serves static plugin files (`index.js`, `panel.html`, `style.css`, `assets/*`, `data/*`) with strict path-jail validation and `Cache-Control: no-cache`. |
| `GET` | `/plugins/_sdk/bridge.js` | Embedded/static JS bridge for `"runtime": "iframe"` plugins (`window.MICAPSPlugin`). |
| `GET` | `/api/plugins/{id}/files` | *(Requires `permissions.localFiles: true`)* Lists files under `server/plugins/{id}/data/` (name, size, mtime) so plugins can drive a timeline from local files. |
| `ANY` | `/api/plugins/{id}/proxy` | Server-side HTTP proxy for CORS-free Internet & Local Server requests. |

### 4.3 Proxy Specification & Security Model (`/api/plugins/{id}/proxy`)

- **Request format**:
  - Target URL passed via `?url=<encoded-target>` (supports `GET`, `POST`, `PUT`, `DELETE`, `HEAD`) OR JSON envelope `POST /api/plugins/{id}/proxy` with `{ url, method, headers, body, responseType }`.
  - Recommended simple form for plugin authors:
    `GET /api/plugins/typhoon-live/proxy?url=https%3A%2F%2Fapi.open-meteo.com%2Fv1%2Fforecast%3Flatitude%3D39.9%26longitude%3D116.4`
- **Security checks (enforced in Go before dialing)**:
  1. Plugin `{id}` must exist and be enabled.
  2. `PluginProxyMode != "disabled"`.
  3. Target URL scheme MUST be `http` or `https` (rejects `file://`, `ftp://`, `gopher://`).
  4. Target URL MUST match at least one pattern in `manifest.Permissions.Network` (unless `PluginProxyMode == "open"`).
  5. Resolved IP check via custom `net.Dialer.Control` (prevents DNS rebinding):
     - Always block cloud metadata & link-local (`169.254.0.0/16`, `fe80::/10`).
     - If `!cfg.PluginAllowLocal`, block loopback (`127.0.0.0/8`, `::1`) and private RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`).
     - When `cfg.PluginAllowLocal == true` (default for workstation deployment), local/LAN targets are allowed **only if explicitly matched** by `permissions.network`.
  6. Strip sensitive hop-by-hop headers; enforce request timeout (30s) and response body cap (25 MB via `io.LimitReader`).
  7. Forward `Content-Type` and status code back to client with CORS headers already added by `corsMiddleware`.
- **Static File Path Jail (`/plugins/{id}/*`)**:
  - Clean path, forbid `..`, resolve symlinks with `filepath.EvalSymlinks`, verify resolved path has prefix `<pluginsRoot>/<id>/`, reject access to hidden dotfiles (`.env`, `.git`, `.state.json`).

---

## 5. Client Plugin Runtime Design (`client/src/plugins/`)

### 5.1 Modules

| File | Responsibility |
|---|---|
| `client/src/plugins/pluginRegistry.svelte.js` | Svelte 5 `$state` store: `plugins[]`, `activePanels[]`, `pluginPresets[]`, `pluginMenuItems[]`, `loading`, `errors`. |
| `client/src/plugins/pluginHost.js` | Fetches `/api/plugins`, dynamically imports enabled `"module"` plugins (`import(entryUrl)`), boots `"iframe"` plugins, isolates failures via `Promise.allSettled`, tracks disposables per plugin, and handles hot-reload (`deactivate` → cleanup → re-import → `activate`). |
| `client/src/plugins/pluginContext.js` | Builds the scoped `ctx` API object for each plugin and registers every created layer/panel/preset/listener in the plugin's disposable tracker. |
| `client/src/components/PluginPanelHost.svelte` | Renders mounted plugin panels (draggable/closable floating window or side drawer). Uses **Shadow DOM** for `"module"` HTML/CSS panels (injecting CSS custom properties `--bg-panel`, `--text-primary`, `--border-color`, `--accent-blue` + `data-theme`) and `<iframe sandbox="allow-scripts allow-forms">` for `"iframe"` plugins. |
| `client/src/components/PluginManagerModal.svelte` | Accessible from NavBar `☰` menu (`🧩 Plugins`). Lists installed plugins, status badge (`Active` / `Disabled` / `Error`), declared network hosts, Enable/Disable switch, Open Panel button, Settings editor, and **Reload Plugins (`↻`)** button. |

### 5.2 Plugin Context API (`ctx`)

Every `"module"` plugin exports:

```js
export default {
  async activate(ctx) {
    // Register presets, mount panel, subscribe to events, fetch data...
  },
  async deactivate() {
    // Optional custom cleanup (host also auto-cleans tracked resources)
  }
};
```

#### `ctx` Surface

```ts
interface PluginContext {
  apiVersion: "1.0";
  plugin: {
    id: string;
    manifest: PluginManifest;
    baseUrl: string;          // "/plugins/<id>"
    dataUrl: string;          // "/plugins/<id>/data"
  };

  // 1. Network & Local Data Loading
  http: {
    fetch(url: string, init?: RequestInit): Promise<Response>;       // direct browser fetch
    proxy(url: string, init?: RequestInit): Promise<Response>;       // CORS-free Go proxy (/api/plugins/<id>/proxy)
    proxyJson<T = any>(url: string, init?: RequestInit): Promise<T>;
    localJson<T = any>(relPath: string): Promise<T>;                 // GET /plugins/<id>/data/<relPath>
    listLocalFiles(): Promise<Array<{ name: string; size: number; mtime: string }>>;
  };

  // 2. Map & Native Weather Layer Rendering (auto-integrated with LayersPanel + Legend + Split Windows)
  layers: {
    // Render standard GeoJSON (points, lines, polygons, typhoon tracks, alerts)
    addGeoJSON(opts: {
      id: string;
      name: string;
      data: GeoJSON.FeatureCollection;
      paint?: Record<string, any>;        // MapLibre fill/line/circle/symbol style or multi-layer spec
      type?: "fill" | "line" | "circle" | "symbol";
      winId?: string;                     // defaults to active window
      visible?: boolean;
      legend?: { title: string; items: Array<{ color: string; label: string }> };
      onFeatureClick?: (feature: any, lngLat: [number, number]) => void;
    }): string;

    // Render 2D meteorological grid using MICAPS-Web's built-in contour + raster + legend engine!
    addGrid(opts: {
      id: string;
      name: string;
      element: string;                    // e.g. "TMP", "RAIN12", "HGT", or custom
      gridData: {
        header: { start_lon: number; end_lon: number; start_lat: number; end_lat: number; dx: number; dy: number; n_lon: number; n_lat: number };
        values: number[][];               // or u/v for vector wind!
        u?: number[][];
        v?: number[][];
        stats?: { min: number; max: number };
      };
      colormap?: string;                  // built-in colormap name or custom stops
      render?: { showFill?: boolean; showLine?: boolean; showRaster?: boolean; showLabels?: boolean; opacity?: number; interval?: number };
      winId?: string;
    }): string;

    // Render georeferenced PNG/JPEG/WebP overlay (e.g. external satellite or radar image)
    addImageOverlay(opts: {
      id: string;
      name: string;
      url: string;                        // direct URL or proxy URL
      bounds: [[number, number], [number, number], [number, number], [number, number]];
      opacity?: number;
      winId?: string;
    }): string;

    // Render external/local XYZ or WMS raster tiles (e.g. RainViewer, OpenWeather, local tile server)
    addTileLayer(opts: {
      id: string;
      name: string;
      tiles: string[];                    // e.g. ["https://tile.rainviewer.com/.../{z}/{x}/{y}.png"]
      tileSize?: number;
      opacity?: number;
      attribution?: string;
      winId?: string;
    }): string;

    // Render station plots using MICAPS-Web station renderer
    addStations(opts: {
      id: string;
      name: string;
      stations: Array<{ id?: string; lon: number; lat: number; [field: string]: any }>;
      winId?: string;
    }): string;

    update(layerId: string, patch: any, winId?: string): void;
    setVisibility(layerId: string, visible: boolean, winId?: string): void;
    remove(layerId: string, winId?: string): void;
    clearAll(): void;
  };

  // 3. Preset Menu & Dataset Lifecycle Integration
  presets: {
    register(preset: {
      id: string;
      name: string;
      name_zh?: string;
      category?: string;                  // defaults to "Plugins"
      category_zh?: string;               // defaults to "插件数据源"
      hasLevel?: boolean;
      levels?: number[];
      defaultLevel?: number;
      isObservation?: boolean;
      // Called by presetLoader when user selects preset, steps timeline, or changes level!
      onLoad: (req: {
        winId: string;
        period: number | null;
        level: number | null;
        obsTime: string | null;
        isTimeStep: boolean;
        signal: AbortSignal;
      }) => Promise<void>;
      onUnload?: (winId: string) => void;
    }): () => void;
  };

  // 4. Timeline, Level & Map Interaction
  timeline: {
    getState(winId?: string): { mode: "obs" | "nwp"; period: number; cycle: string | null; obsTime: string | null; stepLength: number };
    setObsFrames(files: string[], activeFile?: string, winId?: string): void;
    onChange(cb: (ev: { winId: string; mode: string; period?: number; cycle?: string; obsTime?: string }) => void): () => void;
  };

  map: {
    getActiveWindowId(): string;
    getBounds(winId?: string): [[number, number], [number, number]] | null;
    flyTo(opts: { center: [number, number]; zoom?: number }, winId?: string): void;
    onClick(cb: (ev: { lngLat: [number, number]; winId: string }) => void): () => void;
    onMoveEnd(cb: (ev: { bounds: [[number, number], [number, number]]; zoom: number; winId: string }) => void): () => void;
  };

  // 5. Custom HTML/CSS UI Panels & Notifications
  ui: {
    mountPanel(opts?: {
      id?: string;
      title?: string;
      html?: string;                      // inline HTML or auto-loaded from manifest.panel.html
      css?: string;                       // inline CSS or auto-loaded from manifest.panel.css
      width?: number;
      height?: number;
      dock?: "floating" | "right";
    }): Promise<{ root: ShadowRoot; close: () => void; setTitle: (t: string) => void }>;
    closePanel(id?: string): void;
    toast(type: "info" | "success" | "warning" | "error", message: string): void;
    getTheme(): "dark" | "light" | "brutalism";
    getLocale(): "en" | "zh";
    onThemeChange(cb: (theme: string) => void): () => void;
    onLocaleChange(cb: (locale: string) => void): () => void;
  };

  // 6. Scoped Settings & Persistence
  storage: {
    get<T = any>(key: string, fallback?: T): T;
    set(key: string, value: any): void;
    remove(key: string): void;
  };
  settings: {
    getAll(): Record<string, any>;
    get<T = any>(key: string): T;
    onChange(cb: (settings: Record<string, any>) => void): () => void;
  };

  // 7. Optional Read-Only Access to Built-In MICAPS Data (requires permissions.micapsApi: true)
  micaps?: {
    fetchTree(path: string, limit?: number): Promise<any[]>;
    fetchGrid(path: string, file: string, level?: number): Promise<any>;
  };
}
```

### 5.3 Integration with Existing MICAPS-Web Subsystems

- **Preset Menu (`PresetMenu.svelte` + `presets.js`)**:
  - Plugin-registered presets are appended as a dedicated `"Plugins / 插件"` group in `PRESET_GROUPS` (tagged with `isPlugin: true, pluginId`).
  - When selected, `presetLoader.js` recognizes `layer.type === "plugin"` (or `group.isPlugin`) and invokes the plugin's `onLoad({ winId, period, level, obsTime, isTimeStep, signal })`.
  - Respects **Replace / Overlay mode** automatically — users can overlay a plugin's typhoon track or local radar onto ECMWF 500 hPa HGT!
- **Layers Panel (`LayersPanel.svelte` + `layersCore.js`)**:
  - Plugin layers register in `windowLayersMap` with `type: "plugin-geojson" | "plugin-tile" | "plugin-image"` (or native `"contour" | "wind" | "station"` for `addGrid` / `addStations`) and `pluginId`.
  - Eye toggle (`👁`), opacity slider, and remove (`✕`) in `LayersPanel` route cleanly through `actionsDispatcher.js` to the plugin layer adapter.
- **Window & Split-View Isolation**:
  - Every `ctx.layers.*` call scopes MapLibre source/layer IDs with `plugin-<pluginId>-<layerId>` on the target window's `map` instance, so multi-window tabs and split layouts stay isolated.
- **Automatic Cleanup on Disable / Reload**:
  - `pluginHost.js` wraps every `ctx.*` registration call and appends a cleanup callback to `disposables[pluginId]`.
  - On `disable` or `reload`, the host invokes `plugin.deactivate?.()` (wrapped in try/catch with timeout) and then executes all disposables — guaranteeing no leaked map layers, panels, timers, or event listeners.

---

## 6. Authoring Examples

### Example A — Internet Data Plugin with Custom HTML/CSS Panel (`server/plugins/open-meteo-point/`)

**`server/plugins/open-meteo-point/plugin.json`**
```json
{
  "manifestVersion": 1,
  "id": "open-meteo-point",
  "name": "Open-Meteo Point Forecast",
  "name_zh": "Open-Meteo 单点预报",
  "version": "1.0.0",
  "runtime": "module",
  "entry": "index.js",
  "panel": { "html": "panel.html", "css": "style.css", "width": 320, "height": 360 },
  "permissions": {
    "network": ["https://api.open-meteo.com/*"]
  }
}
```

**`server/plugins/open-meteo-point/panel.html`**
```html
<div class="om-box">
  <p class="om-hint">Click anywhere on the map to fetch 24h temperature & rain from Open-Meteo.</p>
  <div id="om-coord" class="om-coord">--</div>
  <div id="om-table" class="om-table"></div>
</div>
```

**`server/plugins/open-meteo-point/style.css`**
```css
.om-box { padding: 12px; font-family: system-ui, sans-serif; color: var(--text-primary); }
.om-coord { font-family: monospace; margin: 8px 0; color: var(--accent-blue); }
.om-row { display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid var(--border-color); font-size: 12px; }
```

**`server/plugins/open-meteo-point/index.js`**
```js
export default {
  async activate(ctx) {
    const panel = await ctx.ui.mountPanel({ title: "Open-Meteo Point" });
    const coordEl = panel.root.getElementById("om-coord");
    const tableEl = panel.root.getElementById("om-table");

    ctx.map.onClick(async ({ lngLat: [lon, lat] }) => {
      coordEl.textContent = `${lat.toFixed(2)}°N, ${lon.toFixed(2)}°E — loading...`;
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&hourly=temperature_2m,precipitation&forecast_days=1`;
      try {
        const data = await ctx.http.proxyJson(url);
        coordEl.textContent = `${lat.toFixed(2)}°N, ${lon.toFixed(2)}°E`;
        tableEl.innerHTML = data.hourly.time.slice(0, 12).map((t, i) =>
          `<div class="om-row"><span>${t.slice(11, 16)}</span><span>${data.hourly.temperature_2m[i]}°C</span><span>${data.hourly.precipitation[i]} mm</span></div>`
        ).join("");
        ctx.layers.addGeoJSON({
          id: "selected-point",
          name: "Open-Meteo Probe",
          type: "circle",
          paint: { "circle-radius": 6, "circle-color": "#58a6ff", "circle-stroke-width": 2, "circle-stroke-color": "#fff" },
          data: { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: {} }] }
        });
      } catch (err) {
        ctx.ui.toast("error", `Open-Meteo error: ${err.message}`);
      }
    });
  }
};
```

### Example B — Local Server AI-NWP Grid Plugin (`server/plugins/local-ai-model/`)

**`server/plugins/local-ai-model/index.js`**
```js
export default {
  activate(ctx) {
    const baseUrl = ctx.settings.get("apiBaseUrl") || "http://127.0.0.1:5000";

    ctx.presets.register({
      id: "local-ai-rain12",
      name: "Local AI Rain12",
      name_zh: "本地 AI 12小时降水",
      hasLevel: false,
      isObservation: false,
      async onLoad({ winId, period, signal }) {
        const lead = period ?? 24;
        // Fetches grid JSON from user's local Python server via CORS-free proxy
        const gridData = await ctx.http.proxyJson(`${baseUrl}/api/grid?element=RAIN12&lead=${lead}`, { signal });
        ctx.layers.addGrid({
          id: "local-ai-rain12-grid",
          name: `Local AI Rain12 (+${lead}h)`,
          element: "RAIN12",
          colormap: "RAIN12",
          gridData,
          render: { showFill: true, showLine: false, opacity: 0.75 },
          winId
        });
      }
    });
  }
};
```

---

## 7. Phased Implementation Plan

### Phase 1 — Go Backend Plugin Server & Allowlisted Proxy
- Add `PluginsDir`, `PluginProxyMode`, `PluginAllowLocal` to `server/config/config.go`.
- Implement `server/handler/plugin_handler.go`:
  - Manifest discovery & validation (`plugin.json`), `.state.json` toggle persistence.
  - Path-jailed static serving `/plugins/{id}/*` + `/api/plugins/{id}/files`.
  - Allowlisted HTTP proxy `/api/plugins/{id}/proxy` with SSRF / metadata IP protection, timeout, and body size cap.
- Wire routes in `server/cmd/main.go`.
- Add Go unit tests (`server/handler/plugin_handler_test.go`) covering manifest validation, path traversal rejection, proxy allowlist matching, loopback/metadata blocking, and hot reload.

### Phase 2 — Client Plugin Runtime, Shadow DOM UI & Manager Modal
- Create `client/src/plugins/pluginRegistry.svelte.js`, `pluginHost.js`, `pluginContext.js`, and `pluginLayerAdapter.js`.
- Create `PluginPanelHost.svelte` (Shadow DOM + sandboxed iframe modes with theme-token forwarding) and `PluginManagerModal.svelte` (NavBar `☰` → `Plugins`).
- Integrate `ctx.layers.*` (`addGeoJSON`, `addGrid`, `addImageOverlay`, `addTileLayer`, `addStations`) with `layersCore.js`, `actionsDispatcher.js`, and `legend.js`.
- Integrate `ctx.presets.register(...)` with `presets.js` + `presetLoader.js`.
- Add Bun unit tests (`client/test/plugins/plugin_runtime.test.js`) covering plugin lifecycle, auto-cleanup on deactivate/reload, error isolation, preset registration, and layer actions.

### Phase 3 — Starter Reference Plugins & Docs
- Add 2 disabled-by-default reference templates under `server/plugins/`:
  - `_example-internet-geojson/` (internet data + custom HTML/CSS panel)
  - `_example-local-grid/` (local server / `data/` JSON grid rendered through native contour/raster engine)
- Document plugin authoring in `Architecture.md` and `server/plugins/README.md`.

---

## 8. Open Decisions to Confirm Before Implementation

1. **Plugin UI Entry Points**: Should plugins appear under a new `"Plugins"` category inside the **Dataset Preset Menu** AND a **Plugins Manager** item in the `☰` menu (recommended), or also get a dedicated icon button on the top `NavBar`?
2. **Proxy Default Policy**: Should `/api/plugins/{id}/proxy` allow local/LAN targets (`127.0.0.1`, `localhost`, `192.168.*`, `10.*`) by default when listed in the plugin's `plugin.json` `permissions.network` (recommended for MICAPS-Web workstations), or require an explicit CLI flag `-plugin-allow-local`?
3. **Runtime Scope for v1**: Do you want **both** `"module"` (ES module + Shadow DOM HTML/CSS panel) and `"iframe"` (standalone HTML page + `postMessage` bridge) in v1, or start with `"module"` + Shadow DOM HTML/CSS first?
4. **Starter Examples**: Would you like a specific real example plugin included out of the box (e.g., Open-Meteo point forecast, RainViewer radar tiles, or a local Python Flask/FastAPI grid template)?
