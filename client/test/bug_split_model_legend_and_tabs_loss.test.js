import { describe, it, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createDefaultTab,
  createDefaultWindow,
  prepareSplitWindows,
  applyAutoAllocation,
  pruneAutoAllocatedWindows,
  isWindowEmpty,
} from "../src/lib/stores/tabsCore.js";
import {
  acquireSvelteLegendOwner,
  releaseSvelteLegendOwner,
  setSvelteLegendOwner,
  hasSvelteLegendOwner,
  clearLegends as coreClearLegends,
  updateLegend as coreUpdateLegend,
  buildLegendItems,
} from "../src/lib/stores/legendCore.js";
import { updateLegend as legacyUpdateLegend, removeLegend as legacyRemoveLegend } from "../src/ui/legend.js";

const SRC_ROOT = join(import.meta.dir, "..", "src");

function mockPanel() {
  const classes = new Set();
  return {
    innerHTML: "",
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
  };
}

describe("Split-model legend disappearance & existing tab preservation (win-btn-max / btn-restore-split-preview)", () => {
  afterEach(() => {
    setSvelteLegendOwner(false);
    coreClearLegends("win-a");
    coreClearLegends("win-b");
  });

  it("1. Ref-counted Svelte legend ownership survives per-window Legend unmounts when switching into split-model", () => {
    const panel = mockPanel();
    const prevDoc = globalThis.document;
    globalThis.document = { getElementById: (id) => (id === "legend-panel" ? panel : null) };
    try {
      // Global <Legend /> mounts in App.svelte
      acquireSvelteLegendOwner();
      expect(hasSvelteLegendOwner()).toBe(true);

      // Independent 2x2 split mounts 4 per-window <Legend perWindow={true} /> instances
      acquireSvelteLegendOwner();
      acquireSvelteLegendOwner();
      acquireSvelteLegendOwner();
      acquireSvelteLegendOwner();
      expect(hasSvelteLegendOwner()).toBe(true);

      // Switching to split-model / 1x1 / win-btn-max unmounts the 4 per-window <Legend /> instances
      releaseSvelteLegendOwner();
      releaseSvelteLegendOwner();
      releaseSvelteLegendOwner();
      releaseSvelteLegendOwner();

      // Global <Legend /> is STILL mounted, so ownership MUST remain true
      expect(hasSvelteLegendOwner()).toBe(true);

      // A missing-data split-model pane calling removeLegend must NOT let legacy DOM hide #legend-panel
      panel.innerHTML = "<div class='legend-item'>active</div>";
      legacyUpdateLegend("RAIN12", "RAIN12", 0, 50, { id: "win-a", winIdx: 0 });
      legacyRemoveLegend("RAIN12", { id: "win-b", winIdx: 1 });
      expect(panel.classList.contains("hidden")).toBe(false);
      expect(panel.innerHTML).toContain("active");

      // Only after the last (global) Svelte Legend unmounts does ownership drop to false
      releaseSvelteLegendOwner();
      expect(hasSvelteLegendOwner()).toBe(false);
    } finally {
      if (prevDoc !== undefined) globalThis.document = prevDoc;
      else delete globalThis.document;
    }
  });

  it("2. Switching from independent 2x2 split (or maximized preview) to split-model preserves ALL existing user tabs untouched", () => {
    const tab = createDefaultTab(1);
    const wSurface = {
      ...createDefaultWindow(0, 1),
      id: "win-surface",
      title: "Surface Synoptic",
      model: "SURFACE",
      isObservation: true,
      isAutoAllocated: false,
      activeGroup: { id: "composite-surface", isObservation: true, layers: [{ id: "surface-obs", type: "station", model: "SURFACE" }] },
    };
    const wUpper = {
      ...createDefaultWindow(1, 1),
      id: "win-upper",
      title: "500 hPa Upper-Air",
      model: "UPPER_AIR",
      level: 500,
      isObservation: true,
      isAutoAllocated: false,
      activeGroup: { id: "composite-upperair-500", isObservation: true, layers: [{ id: "upperair-obs-500", type: "station", model: "UPPER_AIR" }] },
    };
    const wRain = {
      ...createDefaultWindow(2, 1),
      id: "win-rain",
      title: "ECMWF_HR Rain12",
      model: "ECMWF_HR",
      element: "RAIN12",
      period: 24,
      isObservation: false,
      isAutoAllocated: false,
      activeGroup: {
        id: "ecmwf-rain12",
        hasLevel: false,
        layers: [{ id: "contour-ecmwf-rain12", type: "contour", model: "ECMWF_HR", element: "RAIN12", path: "ECMWF_HR/RAIN12" }],
      },
    };
    const wEmpty = {
      ...createDefaultWindow(3, 1),
      id: "win-empty",
      isAutoAllocated: false,
    };

    // User is already in 2x2 independent split (e.g. after win-btn-max from 1x1) and focuses wRain
    tab.windows = [wSurface, wUpper, wRain, wEmpty];
    tab.layout = "2x2";
    tab.autoAllocation = "model";
    tab.activeWinIdx = 2;

    // Call prepareSplitWindows with wasTab=false (simulating already-split layout)
    prepareSplitWindows(tab, 4, wRain, isWindowEmpty, false, 4);
    applyAutoAllocation(tab, "model", wRain);

    // wRain is initiator at slot 0, slots 1..3 are ephemeral model children, wSurface & wUpper MUST survive untouched!
    expect(tab.windows[0].id).toBe("win-rain");
    expect(tab.windows[0].isAutoAllocated).toBe(false);
    expect(tab.windows.some((w) => w.id === "win-surface")).toBe(true);
    expect(tab.windows.some((w) => w.id === "win-upper")).toBe(true);
    expect(wSurface.isAutoAllocated).toBe(false);
    expect(wSurface.activeGroup.id).toBe("composite-surface");
    expect(wUpper.isAutoAllocated).toBe(false);
    expect(wUpper.activeGroup.id).toBe("composite-upperair-500");

    // Collapsing split-model back to 1x1 must prune ONLY ephemeral slots, keeping wRain, wSurface, and wUpper!
    pruneAutoAllocatedWindows(tab, { keepCount: 0 });
    const survivorIds = tab.windows.map((w) => w.id);
    expect(survivorIds).toContain("win-rain");
    expect(survivorIds).toContain("win-surface");
    expect(survivorIds).toContain("win-upper");
    expect(survivorIds.length).toBe(3);
  });

  it("3. Switching to another independent tab during split-model (or win-btn-max preview) and re-splitting preserves the original tab", () => {
    const tab = createDefaultTab(1);
    const wTabA = {
      ...createDefaultWindow(0, 1),
      id: "win-tab-a",
      model: "ECMWF_HR",
      element: "TMP",
      level: 500,
      period: 24,
      isAutoAllocated: false,
      activeGroup: { id: "g-tmp-500", layers: [{ id: "c-tmp", type: "contour", model: "ECMWF_HR", element: "TMP", level: 500 }] },
    };
    const wTabB = {
      ...createDefaultWindow(1, 1),
      id: "win-tab-b",
      model: "ECMWF_HR",
      element: "RAIN12",
      period: 24,
      isAutoAllocated: false,
      activeGroup: { id: "g-rain12", hasLevel: false, layers: [{ id: "c-rain", type: "contour", model: "ECMWF_HR", element: "RAIN12" }] },
    };

    tab.windows = [wTabA, wTabB];
    tab.layout = "2x2";
    tab.autoAllocation = "model";
    tab.activeWinIdx = 0;

    prepareSplitWindows(tab, 4, wTabA, isWindowEmpty, true);
    applyAutoAllocation(tab, "model", wTabA);
    expect(tab.windows.length).toBe(5); // wTabA + 3 children + wTabB

    // User enters win-btn-max preview, selects wTabB, and triggers split-model while layout is still "2x2" (wasTab=false)
    tab.isMaximizedPreview = true;
    tab.activeWinIdx = tab.windows.indexOf(wTabB);
    tab.isMaximizedPreview = false;
    prepareSplitWindows(tab, 4, wTabB, isWindowEmpty, false, 4);
    applyAutoAllocation(tab, "model", wTabB);

    // wTabB is now initiator at slot 0; old ephemeral children reclaimed; wTabA preserved intact as busyWin!
    expect(tab.windows[0].id).toBe("win-tab-b");
    expect(tab.windows[0].isAutoAllocated).toBe(false);
    const preservedA = tab.windows.find((w) => w.id === "win-tab-a");
    expect(preservedA).toBeDefined();
    expect(preservedA.isAutoAllocated).toBe(false);
    expect(preservedA.activeGroup.id).toBe("g-tmp-500");
    expect(tab.windows.length).toBe(5);
  });

  it("4. App.svelte and Legend.svelte wire ref-counted ownership, fallbackWinIds, and prepareSplitWindows in handleSelectAutoAlloc", () => {
    const legendSrc = readFileSync(join(SRC_ROOT, "components/Legend.svelte"), "utf8");
    expect(legendSrc).toContain("acquireSvelteLegendOwner()");
    expect(legendSrc).toContain("releaseSvelteLegendOwner()");
    expect(legendSrc).toContain("fallbackWinIds");

    const appSrc = readFileSync(join(SRC_ROOT, "App.svelte"), "utf8");
    expect(appSrc).toContain("!activeTab.isMaximizedPreview");
    expect(appSrc).toContain("sharedLegendFallbackWinIds");
    const selectAllocChunk = appSrc.slice(
      appSrc.indexOf("async function handleSelectAutoAlloc"),
      appSrc.indexOf("async function handleToggleAutoAlloc")
    );
    expect(selectAllocChunk).toContain("activeTab.isMaximizedPreview = false");
    expect(selectAllocChunk).toContain("prepareSplitWindows(");

    // Verify shared legend fallback data lookup works when focused pane has empty legend
    coreUpdateLegend("RAIN12", "RAIN12", 0, 50, { id: "win-a", winIdx: 0 });
    expect(buildLegendItems("win-b").length).toBe(0);
    expect(buildLegendItems("win-a").length).toBe(1);
  });
});
