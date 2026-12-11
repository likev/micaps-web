# MICAPS-Web

**MICAPS-Web** is a high-performance, modern web-based meteorological visualization and analysis workstation designed to modernize and replace desktop meteorologist tools (CMA MICAPS 4). It bridges distributed big data storage (Apache Cassandra / BDStore) with modern WebGL map visualization and in-browser scientific algorithms.

---

## Key Features

- **Offline Vector Basemap**: Local PMTiles (`map-china.pmtiles`) providing China national borders, provincial boundaries, and graticule coordinates with zero external network dependencies, plus Dark, Light, and Brutalism themes and runtime projection switching.
- **In-Browser Contouring (`griddata-js`)**: Client-side Marching Squares generation of filled isobands (`contourf`) and smooth contour lines (`contour`) from NWP grids and objective station analyses with sub-1.5s execution.
- **Standard WMO / NOAA Station Weather Plot**: Standard 9-position synoptic station model (CIMSS / NOAA WPC) with 110° metric wind barbs, sky cover octas, sea-level pressure, temperature, dewpoint, weather glyphs, LoD decluttering, and a live **Plot Scale** (`0.70×–1.60×`) slider.
- **Satellite & Radar Remote Sensing**: Native AWX decoding for FY-4B (15-channel CHINA & DISK) and FY-2G (CTT, QPE, AMV, Dust RGB), SWAN 3D radar mosaics, solar lighting compensation, and backend disk-cache prefetch (`POST /api/prefetch`).
- **Replace / Overlay Mode & Dataset Group Focus**: Toggle between **Replace** and **Overlay** loading in the status bar to stack multi-cadence datasets (e.g., Surface + FY-4B Cloud + NWP) with a 24-hour hold cap, per-group focus ownership for timeline/levels/↑↓ keys, and clean `No Data` indicators.
- **High-Cadence Timeline, Auto-Refresh & History Mode**: Gap-compressed observation time scrubber (`3h`/`6h`/`24h`/`All`), 1-minute silent **Auto-Refresh** toggle in `.status-bar-center` (pauses during playback and History Mode, preserves step length and hidden-layer states), and date-scoped **History Mode**.
- **Multi-Tab & Split Contrast Workstation**: `1×1`, `1×2`, `2×2`, `2×3`, and `3×2` split layouts with synchronized pan/zoom/cursor, auto-allocation by **Level / Model / Step / Time**, parallel split-model stepping, and `{model-name}` / `{level}` title templates.
- **Vertical Soundings & Transects**: Upper-air T-lnP Skew-T diagrams, EC Time–Height cross-sections (1000–200 hPa), Line–Height vertical transects, and Time–Line Hovmöller plots backed by streaming NDJSON endpoints and on-disk caching.
- **User Plugin Subsystem (`server/plugins/`)**: Write self-contained JS/HTML/CSS plugins rendered inside a Shadow DOM host with scoped server-side HTTP proxy allowlists (supporting local/LAN services by default), managed via the Preset Menu and **Plugins Manager**.
- **Bilingual UI & Multi-User Config Profiles**: Instant EN/ZH language switching, per-user configuration profiles (`X-Micaps-User`), standalone `colormaps.json`, and a foldable JSON configuration editor.
- **Auto-Discovery of Cassandra Clusters & Opt-In HTTP Gzip**: Automatically discovers `MICAPS.exe.config` and load-balances across reachable `ClusterIPAddress` nodes; supports opt-in `-gzip` HTTP compression for remote/WAN deployments (off by default).

---

## Quick Start

### 1. Configuration Options
- **Auto-Detection**: Place your existing `MICAPS.exe.config` in the same directory as the executable. The server will automatically detect it and select an accessible `ClusterIPAddress`.
- **CLI Flags**:
  - `-host <ip>`: Cassandra cluster host IP or hostname
  - `-cport <port>`: Cassandra CQL port (default `9042`, or `45061` for tunnel)
  - `-port <port>`: HTTP workstation port (default `8088`)
  - `-tunnel`: Enable reverse proxy tunnel mode (default `false`)
  - `-mock`: Enable offline synthetic mock data generator (default `false`)
  - `-gzip`: Enable HTTP gzip response compression for API and static assets (default `false`; also `ENABLE_GZIP=true`)
  - `-static <path>`: Path to frontend `dist` directory (default `../client/dist`)
  - `-pmtiles <path>`: Path to `map-china.pmtiles` file (default `../client/map/map-china.pmtiles`)
  - `-th-cache-dir <path>`: Server-side on-disk file cache directory for profile grids and satellite prefetch (default `./th-cache`)
  - `-th-cache-mb <int>`: Server file cache disk cap in MB (default `2000`, `0` to disable)
  - `-th-cache-ttl <duration>`: File cache entry TTL (default `6h`)
  - `-prefetch-workers <int>`: Worker pool size for backend cache warming (default `3`, `0` to disable)
  - `-prefetch-queue <int>`: Bounded job queue size for backend cache warming (default `64`)
  - `-users-dir <path>`: Path to per-user configuration directory (default `./users`)
  - `-plugins-dir <path>`: Path to user plugins directory (default `./plugins` or `./server/plugins`)
  - `-plugin-proxy <mode>`: Plugin HTTP proxy mode: `allowlist` (default), `open`, or `disabled`
  - `-plugin-allow-local`: Allow plugin proxy requests to loopback/LAN targets declared in `plugin.json` (default `true`)

### 2. Run Server

#### On Linux / macOS:
```bash
cd server
./micaps-server -host 159.223.110.159 -cport 45061 -port 8088
# Add -gzip when serving over WAN / remote tunnels:
./micaps-server -host 159.223.110.159 -cport 45061 -port 8088 -gzip
```

#### On Windows 10/11:
Run the pre-compiled 64-bit Windows binary:
```cmd
cd server
micaps-server.exe -host 159.223.110.159 -cport 45061 -port 8088
```

### 3. Open Workstation
Open your browser at:
```text
http://localhost:8088
```

---

## Architecture & Technical Reference

For detailed architecture diagrams, directory structure, runtime `config.json` / `colormaps.json` schemas, plugin subsystem details, build workflows, Bun/Go/tinybrowser testing, and full API references, see [**Architecture.md**](Architecture.md).
