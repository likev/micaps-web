# MICAPS-Web Plugins (`server/plugins/`)

Drop any plugin folder into `server/plugins/<plugin-id>/` containing plain **JS (ES Module) / HTML / CSS** — no build step required. Click **☰ → Plugins → Reload** (or refresh the browser) to load it live.

## Minimal Plugin Structure

```text
server/plugins/my-plugin/
├── plugin.json      # Required manifest (id must match folder name)
├── index.js         # Required ES module: export default { activate(ctx), deactivate() }
├── panel.html       # Optional floating UI markup (mounted in Shadow DOM)
├── style.css        # Optional scoped styles (inherits --bg-panel, --text-primary, etc.)
└── data/            # Optional local files served at /plugins/my-plugin/data/*
```

## Loading Data from Internet or Local Server

Declare allowed target URLs in `plugin.json`:

```json
{
  "manifestVersion": 1,
  "id": "my-plugin",
  "name": "My Data Plugin",
  "version": "1.0.0",
  "entry": "index.js",
  "permissions": {
    "localFiles": true,
    "network": [
      "https://api.open-meteo.com/*",
      "http://127.0.0.1:5000/*",
      "http://192.168.1.*:*/api/*"
    ]
  }
}
```

Then fetch via the built-in CORS-free Go proxy:

```js
// From internet or local Python/Node server:
const points = await ctx.http.proxyJson("http://127.0.0.1:5000/api/points");
ctx.layers.addPoints({ id: "pts", name: "Local Points", points, colormap: "TMP", unit: "°C" });

// Or render a 2D grid with native MICAPS-Web contours, shading, and legend:
const grid = await ctx.http.proxyJson("http://127.0.0.1:5000/api/grid");
ctx.layers.addGrid({ id: "g", name: "Local Grid", element: "TMP", gridData: grid });
```

## Supported Formats

- **Point list (`ctx.layers.addPoints`)**: `[{ lon: 116.4, lat: 39.9, val: 12.4, name?: "Beijing" }, ...]`
  - Optional IDW contouring: `ctx.layers.interpolatePointsToGrid(points)` → `ctx.layers.addGrid(...)`
- **2D Grid (`ctx.layers.addGrid`)**:
  - Simplified: `{ lons: [...], lats: [...], values: number[][] }`
  - Or native MICAPS grid: `{ header: { start_lon, end_lon, start_lat, end_lat, dx, dy, n_lon, n_lat }, values: number[][] }`
- **GeoJSON (`ctx.layers.addGeoJSON`)**: standard GeoJSON `FeatureCollection` (`circle`, `line`, `fill`, `symbol`).
- **Image Overlay (`ctx.layers.addImageOverlay`)** & **XYZ/WMS Tiles (`ctx.layers.addTileLayer`)**.

## Starter Template

See `server/plugins/local-point-grid-demo/` for a complete working example.
