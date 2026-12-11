// actionsDispatcher.js - Main dispatcher for layer control events and mutations
import { removeContourLayer, setLayerIsobandVisibility } from "../../layers/contourLayer.js";
import { removeStationLayer } from "../../layers/stationLayer.js";
import { setRasterVisibility, removeRasterLayer } from "../../layers/rasterLayer.js";
import { stopWindAnimation, removeGridWindBarbs } from "../../layers/windLayer.js";
import { appState } from "../../store/appState.js";
import { getActiveWindow, getWindowById, updateWindowTitle } from "../tabWindowManager.js";
import { getLayersForWindow } from "./layerStore.js";
import { updateLegend, removeLegend } from "../legend.js";
import { removeDerivedLayerFromPreset } from "../../config/presets.js";
import { triggerRasterOverlay, triggerWindStreamlines } from "../../services/overlayTriggers.js";
import { handleVisibilityAction } from "./visibilityActions.js";
import { handleConfigAction } from "./configActions.js";
import { handleAddContourAction } from "./derivedContourActions.js";
import { removeTLogPLayer } from "../../layers/tlogp/tlogpLayer.js";
import { removeTimeHeightLayer } from "../../layers/timeheight/timeHeightLayer.js";
import { removeLineHeightLayer, removeHovmollerLayer } from "../../layers/lineprofile/lineProfileLayer.js";
import { removeEventLayer } from "../../layers/eventLayer.js";
import { removeProfilerLayer } from "../../layers/profilerLayer.js";
import { removeImageLayer } from "../../layers/imageLayer.js";
import { isCustomPluginLayerType, removePluginLayer } from "../../plugins/pluginLayerAdapter.js";

export function handleRemoveAction(map, layerId, layer, win) {
  if ((layer.type === "contour" || layer.type === "wind") && layer.element) {
    removeLegend(layerId || layer.id || layer.element, win);
  }
  if (layer.type === "contour" || layer.type === "wind") {
    removeContourLayer(map, layerId);
    removeRasterLayer(map, layerId);
    if (layer.type === "wind" || layer.config?.showWind) {
      stopWindAnimation(map);
    }
    if (layer.type === "wind" || layer.config?.showBarbs) {
      removeGridWindBarbs(map);
    }

    // ✕ removes the layer from the current window view only (map + layer store).
    // Do NOT splice base preset layers from activeGroup.layers — otherwise Load Data
    // can never restore them because loadPresetGroup iterates the mutated array.
    // Only derived overlays (added at runtime) are removed from the per-window copy;
    // their global persistence is handled by removeDerivedLayerFromPreset (+ autosave).
    const activeGroup = win?.activeGroup || appState.get("activeGroup");
    if (activeGroup?.id || activeGroup?.isOverlay) {
      const isDerivedOverlay = Boolean(layer.derivedFrom || layer.id?.startsWith("contour-surface-") || layer.id?.startsWith("contour-sounding-"));
      if (isDerivedOverlay && activeGroup?.id) {
        removeDerivedLayerFromPreset(activeGroup.id, layer);
      }
      if ((isDerivedOverlay || activeGroup?.isOverlay) && Array.isArray(activeGroup.layers)) {
        const aIdx = activeGroup.layers.findIndex(
          (l) => l.id === layerId || (l.model === layer.model && l.element === layer.element && (!l.id || l.id === layerId))
        );
        if (aIdx >= 0) {
          activeGroup.layers.splice(aIdx, 1);
        }
      }
    }
    if (Array.isArray(win?.derivedContourSnapshots)) {
      win.derivedContourSnapshots = win.derivedContourSnapshots.filter(
        (s) => s.id !== layerId && !(s.model === layer.model && s.element === layer.element && (!s.derivedFrom || !layer.derivedFrom || s.derivedFrom === layer.derivedFrom))
      );
    }
    if (Array.isArray(win?.layerSnapshots)) {
      win.layerSnapshots = win.layerSnapshots.filter(
        (s) => s.id !== layerId && !(s.model === layer.model && s.element === layer.element && (!s.derivedFrom || !layer.derivedFrom || s.derivedFrom === layer.derivedFrom))
      );
    }

    // If in non-preset single-product mode and the base element layer was removed,
    // update win.element to the next remaining weather layer
    if (!activeGroup) {
      const remaining = getLayersForWindow(win).filter(
        (l) => l.type !== "pmtiles" && l.id !== layerId && l.id !== layer?.id
      );
      if (remaining.length > 0) {
        if (
          win &&
          (win.element === layer.element || layerId === `wind-${win.element}` || layerId === `contour-${win.element}`)
        ) {
          const nextLayer = remaining[0];
          win.element = nextLayer.element;
          if (nextLayer.model) win.model = nextLayer.model;
          if (nextLayer.level !== undefined && nextLayer.level !== null) win.level = nextLayer.level;
          updateWindowTitle(win);
        }
      }
    }
  } else if (layer.type === "station") {
    removeStationLayer(map, layerId || layer?.id);
    if (layer.config?.showStreamlines) stopWindAnimation(map);
    if (Array.isArray(win?.layerSnapshots)) {
      win.layerSnapshots = win.layerSnapshots.filter((s) => s.id !== layerId && s.id !== layer?.id);
    }
    if (win?.activeGroup?.isOverlay && Array.isArray(win.activeGroup.layers)) {
      win.activeGroup.layers = win.activeGroup.layers.filter((l) => l && l.id !== layerId && l.id !== layer?.id);
    }
  } else if (layer.type === "tlogp") {
    removeTLogPLayer(map, win, layerId);
  } else if (layer.type === "timeheight") {
    removeTimeHeightLayer(map, win, layerId);
  } else if (layer.type === "lineheight") {
    removeLineHeightLayer(map, win, layerId);
  } else if (layer.type === "hovmoller") {
    removeHovmollerLayer(map, win, layerId);
  } else if (layer.type === "event") {
    removeEventLayer(map, win, layerId);
    if (win?.activeGroup?.isOverlay && Array.isArray(win.activeGroup.layers)) {
      win.activeGroup.layers = win.activeGroup.layers.filter((l) => l && l.id !== layerId && l.id !== layer?.id);
    }
  } else if (layer.type === "profiler") {
    removeProfilerLayer(map, win, layerId);
    if (win?.activeGroup?.isOverlay && Array.isArray(win.activeGroup.layers)) {
      win.activeGroup.layers = win.activeGroup.layers.filter((l) => l && l.id !== layerId && l.id !== layer?.id);
    }
  } else if (layer.type === "image") {
    removeImageLayer(map, win, layerId || layer?.id);
    if (win?.activeGroup?.isOverlay && Array.isArray(win.activeGroup.layers)) {
      win.activeGroup.layers = win.activeGroup.layers.filter((l) => l && l.id !== layerId && l.id !== layer?.id);
    }
  } else if (isCustomPluginLayerType(layer.type)) {
    removePluginLayer(map, layer, win);
    if (win?.activeGroup?.isOverlay && Array.isArray(win.activeGroup.layers)) {
      win.activeGroup.layers = win.activeGroup.layers.filter((l) => l && l.id !== layerId && l.id !== layer?.id);
    }
  }

  const isProfileType = layer?.type === "tlogp" || layer?.type === "timeheight" || layer?.type === "lineheight" || layer?.type === "hovmoller";
  if (win && isProfileType) {
    if (Array.isArray(win.layers)) {
      win.layers = win.layers.filter((l) => l && l.id !== layerId && l.id !== layer?.id && l.type !== layer.type);
    }
    if (Array.isArray(win.activeGroup?.layers)) {
      win.activeGroup.layers = win.activeGroup.layers.filter((l) => l && l.id !== layerId && l.id !== layer?.id && l.type !== layer.type);
    }
    if (Array.isArray(win.layerSnapshots)) {
      win.layerSnapshots = win.layerSnapshots.filter((s) => s && s.id !== layerId && s.id !== layer?.id && s.type !== layer.type);
    }
  }
}

export function handleAuxAction(map, layerId, value, winObj, layer = null) {
  if (layerId === "raster") {
    if (value) {
      const layers = getLayersForWindow(winObj);
      layers.forEach((l) => {
        if (l.type === "contour") {
          l.config = { ...l.config, showFill: false, showRaster: true };
          setLayerIsobandVisibility(map, l.id, false);
        }
      });
      triggerRasterOverlay(map, null, winObj);
    } else {
      setRasterVisibility(map, false);
      const layers = getLayersForWindow(winObj);
      layers.forEach((l) => {
        if (l.config?.showRaster) l.config.showRaster = false;
        const hasShading = l.visible !== false && Boolean(l.config?.showFill);
        if (!hasShading && l.element) removeLegend(l.element, winObj);
      });
    }
  } else if (layerId === "contourf") {
    const layers = getLayersForWindow(winObj);
    const contourLayers = layers.filter((l) => l.type === "contour");
    contourLayers.forEach((l) => {
      l.config = { ...l.config, showFill: value };
      setLayerIsobandVisibility(map, l.id, l.visible !== false && value);
      if (value) {
        l.config.showRaster = false;
        setRasterVisibility(map, false, l.id);
      }
      const hasShading = l.visible !== false && (value || Boolean(l.config?.showRaster));
      if (hasShading) {
        const colormap = (l.colormap && String(l.colormap).startsWith("palette:"))
          ? l.colormap
          : (l.config?.palettePath ? `palette:${l.id}` : (l.colormap || l.element));
        updateLegend(l.element, colormap, l.gridData?.stats?.min, l.gridData?.stats?.max, winObj, {
          layerId: l.id,
          name: l.name,
          resolved: l.resolved,
          status: l.status,
          isSoftStale: l.isSoftStale,
          isHardStale: l.isHardStale,
          isDesync: l.isDesync,
        });
      } else {
        removeLegend(l.id || l.element, winObj);
      }
    });
  } else if (layerId === "wind") {
    if (value) {
      triggerWindStreamlines(map, null, winObj);
    } else {
      stopWindAnimation(map);
    }
  } else if (value === "drawLine" || value === "setA" || value === "setB") {
    const type = layer?.type;
    import("../../layers/lineprofile/lineProfileLayer.js")
      .then(({ lineHeightController, hovmollerController }) => {
        const controller = type === "hovmoller" ? hovmollerController : lineHeightController;
        if (value === "drawLine") controller.startDraw?.(winObj);
        if (value === "setA") controller.setAFromMap?.(winObj);
        if (value === "setB") controller.setBFromMap?.(winObj);
      });
  }
}

export function handleLayerAction(map, action, layerId, value, layer, win = getActiveWindow()) {
  const winObj = typeof win === "string" ? getWindowById(win) || getActiveWindow() : win || getActiveWindow();

  if (action === "visibility") {
    return handleVisibilityAction(map, layerId, value, layer, winObj);
  } else if (action === "config") {
    handleConfigAction(map, layerId, value, layer, winObj);
  } else if (action === "addContour") {
    handleAddContourAction(map, layer, value, winObj);
  } else if (action === "remove") {
    handleRemoveAction(map, layerId, layer, winObj);
  } else if (action === "aux") {
    handleAuxAction(map, layerId, value, winObj, layer);
  }
}
