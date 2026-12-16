import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { updateMapLibreContour } from "../src/layers/contour/contourMapSync.js";
import { registerWindowMapSync } from "../src/ui/tabs/windowMaps.js";
import { tabsState, createDefaultTab, createDefaultWindow } from "../src/lib/stores/tabsCore.js";
import { armContourReRender, disarmAllContourReRenders } from "../src/services/contourReRender.js";
import { addOrUpdateLayer, clearWindowWeatherLayers } from "../src/ui/layerControl.js";

function makeSyncMap(center, zoom) {
  const listeners = new Map();
  const st = { center, zoom, pitch: 0, bearing: 0, jumps: [], isStyleLoaded: true, bootLoaded: true };
  const map = {
    _st: st,
    __styleBootLoaded: true,
    isStyleLoaded: () => st.isStyleLoaded,
    getStyle: () => ({ layers: [{ id: "background" }] }),
    getCenter: () => st.center,
    getZoom: () => st.zoom,
    getPitch: () => st.pitch,
    getBearing: () => st.bearing,
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    off(ev, fn) {
      listeners.get(ev)?.delete(fn);
    },
    once(ev, fn) {
      const wrap = (e) => {
        this.off(ev, wrap);
        fn(e);
      };
      this.on(ev, wrap);
    },
    emit(ev, payload) {
      for (const fn of [...(listeners.get(ev) || [])]) fn(payload);
    },
    jumpTo(opts, eventData) {
      if (opts.center !== undefined) st.center = opts.center;
      if (opts.zoom !== undefined) st.zoom = opts.zoom;
      if (opts.pitch !== undefined) st.pitch = opts.pitch;
      if (opts.bearing !== undefined) st.bearing = opts.bearing;
      st.jumps.push({ opts, eventData });
      this.emit("move", eventData);
    },
  };
  return map;
}

describe("Split-model Rain jitter & drag/zoom responsiveness fixes", () => {
  let cleanups = [];

  beforeEach(() => {
    cleanups = [];
    const tab = createDefaultTab(1);
    tab.layout = "2x2";
    tab.syncMap = true;
    tab.activeWinIdx = 0;
    for (let i = 1; i < 4; i++) {
      tab.windows.push(createDefaultWindow(i, 1));
    }
    tabsState.tabs = [tab];
    tabsState.activeTabId = 1;
    tabsState.syncingTabs.clear();
  });

  afterEach(() => {
    cleanups.forEach((fn) => { try { fn(); } catch {} });
    tabsState.syncingTabs.clear();
  });

  test("label placement nudge does not fire when 0 isolines are visible in viewport or on subsequent setData updates, and tags jumpTo", () => {
    const sources = new Map();
    const layers = new Map();
    const jumps = [];
    let idleCb = null;
    let renderedLines = [];

    const mockMap = {
      getSource: (id) => sources.get(id) || null,
      addSource: (id, def) => {
        const src = { _data: def.data, setData: (d) => { src._data = d; } };
        sources.set(id, src);
      },
      getLayer: (id) => layers.get(id) || null,
      addLayer: (def) => layers.set(def.id, def),
      getLayoutProperty: () => "visible",
      setLayoutProperty: () => {},
      setPaintProperty: () => {},
      getZoom: () => 5.0,
      isMoving: () => false,
      isZooming: () => false,
      once: (ev, cb) => { if (ev === "idle") idleCb = cb; },
      queryRenderedFeatures: ({ layers: qLayers }) => {
        if (qLayers.some((id) => id.endsWith("isoline-layer"))) return renderedLines;
        return []; // 0 rendered labels
      },
      jumpTo: (opts, eventData) => jumps.push({ opts, eventData }),
    };

    const isolines = {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: { value: 10, label: "10" }, geometry: { type: "LineString", coordinates: [[110, 30], [112, 31]] } }],
    };

    // 1. Initial add with 0 visible isolines on screen (sparse rain outside viewport): MUST NOT nudge!
    updateMapLibreContour(mockMap, null, isolines, { layerId: "rain12-ec", visibleIsoline: true, showLabels: true });
    expect(idleCb).toBeTypeOf("function");
    idleCb();
    expect(jumps).toHaveLength(0);

    // 2. Subsequent setData re-render (layer already exists): MUST NOT schedule nudge again!
    idleCb = null;
    renderedLines = [{ id: 1 }];
    updateMapLibreContour(mockMap, null, isolines, { layerId: "rain12-ec", visibleIsoline: true, showLabels: true });
    expect(idleCb).toBeNull();
    expect(jumps).toHaveLength(0);

    // 3. Brand-new layer WITH visible isolines on screen: single one-shot nudge tagged _micapsLabelNudge + _micapsSync
    updateMapLibreContour(mockMap, null, isolines, { layerId: "rain12-new", visibleIsoline: true, showLabels: true });
    expect(idleCb).toBeTypeOf("function");
    idleCb();
    expect(jumps).toHaveLength(1);
    expect(jumps[0].eventData).toEqual({ _micapsLabelNudge: true, _micapsSync: true });
  });

  test("registerWindowMapSync ignores _micapsLabelNudge/_micapsSync, syncs mid-load maps, and never snaps back on active user drag leader", async () => {
    const tab = tabsState.tabs[0];
    const map0 = makeSyncMap([108, 34], 4.2);
    const map1 = makeSyncMap([108, 34], 4.2);
    // Simulate MapLibre mid-load state (isStyleLoaded() === false while tiles stream after boot)
    map1._st.isStyleLoaded = false;

    tab.windows[0].map = map0;
    tab.windows[1].map = map1;
    cleanups.push(registerWindowMapSync(tab.windows[0], map0));
    cleanups.push(registerWindowMapSync(tab.windows[1], map1));

    // 1. Label nudge on map0 MUST NOT propagate to map1
    map0.jumpTo({ zoom: 4.201 }, { _micapsLabelNudge: true, _micapsSync: true });
    await new Promise((r) => setTimeout(r, 40));
    expect(map1._st.jumps).toHaveLength(0);

    // 2. Real user drag on map1 claims leadership and syncs map0 even while map1.isStyleLoaded() is false
    map1.emit("dragstart", { originalEvent: { type: "mousedown" } });
    map1._st.center = [115, 32];
    map1._st.zoom = 5.5;
    map1.emit("move", { originalEvent: { type: "mousemove" } });

    // Stale/programmatic move on map0 during map1's active drag MUST NOT jump back on map1!
    map0._st.center = [108, 34];
    map0.emit("move", {});

    await new Promise((r) => setTimeout(r, 60));

    expect(map1._st.jumps).toHaveLength(0);
    expect(map0._st.center).toEqual([115, 32]);
    expect(map0._st.zoom).toBe(5.5);
    expect(map0._st.jumps.length).toBeGreaterThanOrEqual(2);
    expect(map0._st.jumps[map0._st.jumps.length - 1].eventData).toEqual({ _micapsSync: true });
  });

  test("contourReRender ignores _micapsLabelNudge moveend events and defers while map.isMoving() is true", async () => {
    const handlers = {};
    let moving = false;
    let bounds = [[100, 20], [120, 40]];
    let statsCalls = 0;

    const mockMap = {
      on: (ev, fn) => { (handlers[ev] ||= []).push(fn); },
      off: (ev, fn) => { handlers[ev] = (handlers[ev] || []).filter((x) => x !== fn); },
      getBounds: () => ({ toArray: () => bounds }),
      isMoving: () => moving,
      isZooming: () => false,
      getSource: () => null,
      addSource: () => {},
      getLayer: () => null,
      addLayer: () => {},
      setLayoutProperty: () => {},
      setPaintProperty: () => {},
    };

    const win = { id: "win-rerender-nudge", loadSeq: 1 };
    const nLon = 250, nLat = 250;
    const gridData = {
      header: { start_lon: 90, end_lon: 135, start_lat: 50, end_lat: 10, n_lon: nLon, n_lat: nLat, d_lon: 45 / (nLon - 1), d_lat: -40 / (nLat - 1) },
      values: Float32Array.from({ length: nLon * nLat }, (_, i) => (i % nLon) * 0.2),
      stats: { min: 0, max: 50 },
    };
    const layer = {
      id: "rain12-ec",
      type: "contour",
      element: "RAIN12",
      visible: true,
      path: "ECMWF_HR/RAIN12",
      file: "26121520.024",
      level: null,
      colormap: "RAIN",
      gridData,
      config: { showLine: true, showFill: false, showRaster: true },
    };
    addOrUpdateLayer(layer, win);
    armContourReRender(mockMap, layer, win, {
      maxEffectiveCells: 10,
      onStats: () => { statsCalls++; },
    });

    // 1. Label nudge moveend MUST NOT trigger recompute
    bounds = [[101, 21], [121, 41]];
    for (const fn of handlers.moveend || []) fn({ _micapsLabelNudge: true });
    await new Promise((r) => setTimeout(r, 320));
    expect(statsCalls).toBe(0);

    // 2. While map is actively moving, debounce defers recompute until movement stops
    moving = true;
    for (const fn of handlers.moveend || []) fn({});
    await new Promise((r) => setTimeout(r, 300));
    expect(statsCalls).toBe(0);

    moving = false;
    await new Promise((r) => setTimeout(r, 380));
    expect(statsCalls).toBe(1);

    disarmAllContourReRenders(mockMap, win);
    clearWindowWeatherLayers(win);
  });
});
