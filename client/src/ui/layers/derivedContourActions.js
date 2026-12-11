// derivedContourActions.js - Triggers for adding derived contour layers from wind or station data
import { appState } from "../../store/appState.js";
import { getLayersForWindow, addOrUpdateLayer } from "./layerStore.js";
import { getStationGeoJSON } from "../../layers/stationLayer.js";
import { updateLegend } from "../legend.js";
import { upsertDerivedLayerToPreset } from "../../config/presets.js";
import {
  notifyError,
  triggerRasterOverlay,
  triggerVortDivOverlay,
} from "../../services/overlayTriggers.js";
import { setCachedWindGrid } from "../../utils/windGridCache.js";
import { getLayerGroupId } from "../../lib/services/appWorkflow.js";

function syncDerivedLayerToWindowPreset(activeGroup, layerEntry) {
  if (!activeGroup || !Array.isArray(activeGroup.layers) || !layerEntry) return;
  const index = activeGroup.layers.findIndex((candidate) =>
    candidate?.id === layerEntry.id ||
    (candidate?.derivedFrom && candidate.derivedFrom === layerEntry.derivedFrom && candidate.model === layerEntry.model && candidate.element === layerEntry.element)
  );
  if (index >= 0) {
    activeGroup.layers[index] = {
      ...activeGroup.layers[index],
      ...layerEntry,
      render: { ...(activeGroup.layers[index].render || {}), ...(layerEntry.render || {}) },
    };
  } else {
    activeGroup.layers.push({ ...layerEntry, render: { ...(layerEntry.render || {}) } });
  }
}

export const DERIVED_INDEX_KEYS = new Set([
  "K-INDEX",
  "K_INDEX",
  "SHOWALTER",
  "LIFTED",
  "SWEAT",
  "TT",
  "SHEAR",
  "THICKNESS",
  "TMP_DIFF",
  "T-VARIATION-24H",
  "T_VARIATION_24H",
  "T-VARIATION-48H",
  "T_VARIATION_48H",
  "SLP-VARIATION-24H",
  "SLP_VARIATION_24H",
  "SLP-VARIATION-48H",
  "SLP_VARIATION_48H",
  "T_VAR_24H",
  "T-VAR-24H",
  "T_VAR_48H",
  "T-VAR-48H",
  "SLP_VAR_24H",
  "SLP-VAR-24H",
  "SLP_VAR_48H",
  "SLP-VAR-48H",
]);

export function isServerDerivedElement(val) {
  const norm = (val || "").toUpperCase().trim().replace(/_/g, "-");
  if (DERIVED_INDEX_KEYS.has(norm) || DERIVED_INDEX_KEYS.has((val || "").toUpperCase().trim())) return true;
  if (/^T?(\d+)[-_](\d+)$/.test(norm)) return true;
  if (norm.includes("T-VARIATION") || norm.includes("SLP-VARIATION") || norm.includes("T-VAR") || norm.includes("SLP-VAR")) return true;
  return false;
}

export async function handleDerivedServerContourAction(map, layer, value, winObj) {
  const normVal = (value || "").toUpperCase().trim();
  const rangeMatch = normVal.match(/^T?(\d+)[-_](\d+)$/);
  const isTimeVar = normVal.includes("T-VAR") || normVal.includes("T_VAR") || normVal.includes("SLP-VAR") || normVal.includes("SLP_VAR");

  const isSurface =
    layer?.model === "SURFACE" ||
    (layer?.id && layer.id.includes("surface")) ||
    (layer?.name && layer.name.includes("Surface")) ||
    (!layer?.model && winObj?.model === "SURFACE");

  const isStation =
    isSurface ||
    layer?.type === "station" ||
    layer?.model === "UPPER_AIR" ||
    (layer?.id && layer.id.includes("upper")) ||
    (layer?.name && (layer.name.includes("Sounding") || layer.name.includes("Upper"))) ||
    (!layer?.model && winObj?.model === "UPPER_AIR");

  const activeGroup = winObj?.activeGroup || appState.get("activeGroup");
  const parentGroupId =
    getLayerGroupId(layer, activeGroup, getLayersForWindow(winObj)) ||
    layer?.groupId ||
    layer?._sourceGroupId ||
    activeGroup?.focusedGroupId ||
    activeGroup?.id;

  if (isStation && isSurface) {
    const is48 = normVal.includes("48");
    const isSLP = normVal.includes("SLP") || normVal.includes("PRS");
    const elem = isSLP ? (is48 ? "SLP_VARIATION_48H" : "SLP_VARIATION_24H") : (is48 ? "T_VARIATION_48H" : "T_VARIATION_24H");
    const pathType = isSLP ? (is48 ? "SLP-VARIATION-48H" : "SLP-VARIATION-24H") : (is48 ? "T-VARIATION-48H" : "T-VARIATION-24H");
    const virtualPath = `/api/derived/SURFACE/${pathType}`;
    const elemName = isSLP ? (is48 ? "48h SLP Variation" : "24h SLP Variation") : (is48 ? "48h Temp Variation" : "24h Temp Variation");
    const colormap = isSLP ? "SLP_VAR" : "T_VAR";
    const liveLayerId = `contour-surface-${elem.toLowerCase().replace(/_/g, "-")}`;
    const derivedFrom = layer?.id || "surface-obs";
    const file = layer?.file || winObj?.obsTime || winObj?.file || "";

    const { SURFACE_CONTOUR_CONFIGS, analyzeAndRenderSurfaceContours } = await import(
      "../../layers/surfaceAnalysis.js"
    );
    const { fetchStationObservations } = await import("../../api/catalogApi.js");

    let stnData = null;
    try {
      stnData = await fetchStationObservations(virtualPath, file);
    } catch (err) {
      console.warn("[derivedContourActions] fetchStationObservations failed:", err);
    }

    const geojson =
      stnData && Array.isArray(stnData.features) && stnData.features.length >= 3
        ? stnData
        : layer?.stationsGeoJSON || getStationGeoJSON(map) || winObj?.stationsGeoJSON || appState.get("stationData");

    if (!geojson || !Array.isArray(geojson.features) || geojson.features.length < 3) {
      notifyError(`Insufficient station observations to generate derived ${elemName}.`);
      return;
    }

    const cfg = SURFACE_CONTOUR_CONFIGS[elem] || {};
    const defaultColor = cfg.defaultColor || (isSLP ? "#58a6ff" : "#f85149");

    const res = analyzeAndRenderSurfaceContours(
      map,
      geojson,
      elem,
      {
        layerId: liveLayerId,
        lineColor: defaultColor,
        derivedFrom,
        groupId: parentGroupId,
        sampleTimes: layer?.sampleTimes,
        path: virtualPath,
        colormap,
        showFill: false,
        showLine: true,
        showRaster: false,
      },
      winObj
    );

    const renderedLayer = getLayersForWindow(winObj).find((l) => l.id === liveLayerId);
    if (renderedLayer) {
      renderedLayer.path = virtualPath;
      if (parentGroupId) renderedLayer.groupId = parentGroupId;
    }

    if (res && activeGroup?.id) {
      const derivedEntry = {
        id: liveLayerId,
        model: "SURFACE",
        element: elem,
        name: `Derived ${cfg.name || elemName}`,
        path: virtualPath,
        type: "contour",
        derivedFrom,
        groupId: parentGroupId,
        render: {
          showFill: false,
          showLine: true,
          showRaster: false,
          lineColor: defaultColor,
          colormap,
        },
      };
      upsertDerivedLayerToPreset(parentGroupId || activeGroup.id, derivedEntry);
      syncDerivedLayerToWindowPreset(activeGroup, derivedEntry);
    }
    return;
  }

  if (isStation) {
    let elem = "K_INDEX";
    let lvl = "850-500";
    let virtualPath = "";
    let elemName = "";
    let colormap = "K_INDEX";

    if (isTimeVar) {
      const is48 = normVal.includes("48");
      elem = is48 ? "T_VARIATION_48H" : "T_VARIATION_24H";
      lvl = layer?.level || winObj?.level || "850";
      const pathType = is48 ? "T-VARIATION-48H" : "T-VARIATION-24H";
      virtualPath = `/api/derived/UPPER_AIR/PLOT/${pathType}/${lvl}`;
      elemName = is48 ? `48h T${lvl} Variation` : `24h T${lvl} Variation`;
      colormap = "T_VAR";
    } else if (rangeMatch) {
      elem = "TMP_DIFF";
      lvl = `${rangeMatch[1]}-${rangeMatch[2]}`;
      virtualPath = `/api/derived/UPPER_AIR/PLOT/TMP/${lvl}`;
      elemName = `T${lvl} Difference`;
      colormap = "TMP";
    } else {
      const idx = normVal === "K-INDEX" || normVal === "K" ? "K_INDEX" : normVal;
      elem = idx;
      const pathIdx = normVal === "K_INDEX" ? "K-INDEX" : normVal;
      virtualPath = `/api/derived/UPPER_AIR/PLOT/${pathIdx}`;
      elemName = idx;
      colormap = idx;
    }

    const liveLayerId = `contour-sounding-${elem.toLowerCase().replace(/_/g, "-")}-${lvl}`;
    const derivedFrom = layer?.id || `upperair-obs-${lvl}`;
    const file = layer?.file || winObj?.obsTime || winObj?.file || "";

    const { SOUNDING_CONTOUR_CONFIGS, analyzeAndRenderSoundingElementContour } = await import(
      "../../layers/soundingAnalysis.js"
    );
    const { fetchStationObservations } = await import("../../api/catalogApi.js");

    let stnData = null;
    try {
      stnData = await fetchStationObservations(virtualPath, file);
    } catch (err) {
      console.warn("[derivedContourActions] fetchStationObservations failed:", err);
    }

    const geojson =
      stnData && Array.isArray(stnData.features) && stnData.features.length >= 3
        ? stnData
        : layer?.stationsGeoJSON || getStationGeoJSON(map) || winObj?.stationsGeoJSON || appState.get("stationData");

    if (!geojson || !Array.isArray(geojson.features) || geojson.features.length < 3) {
      notifyError(`Insufficient station observations to generate derived ${elemName}.`);
      return;
    }

    const cfg = SOUNDING_CONTOUR_CONFIGS[elem] || SOUNDING_CONTOUR_CONFIGS.TMP_DIFF || {};
    const defaultColor = cfg.defaultColor || "#f85149";

    const res = analyzeAndRenderSoundingElementContour(
      map,
      geojson,
      lvl,
      elem,
      {
        layerId: liveLayerId,
        lineColor: defaultColor,
        derivedFrom,
        groupId: parentGroupId,
        sampleTimes: layer?.sampleTimes,
        path: virtualPath,
        colormap,
        showFill: Boolean(cfg.showFill),
        showLine: true,
        showRaster: false,
      },
      winObj
    );

    const renderedLayer = getLayersForWindow(winObj).find((l) => l.id === liveLayerId);
    if (renderedLayer) {
      renderedLayer.path = virtualPath;
      if (parentGroupId) renderedLayer.groupId = parentGroupId;
    }

    if (res && activeGroup?.id) {
      const derivedEntry = {
        id: liveLayerId,
        model: "UPPER_AIR",
        element: elem,
        level: lvl,
        name: `Derived ${cfg.name || elemName}`,
        path: virtualPath,
        type: "contour",
        derivedFrom,
        groupId: parentGroupId,
        render: {
          showFill: Boolean(cfg.showFill),
          showLine: true,
          showRaster: false,
          lineColor: defaultColor,
          colormap,
        },
      };
      upsertDerivedLayerToPreset(parentGroupId || activeGroup.id, derivedEntry);
      syncDerivedLayerToWindowPreset(activeGroup, derivedEntry);
    }
    return;
  }

  // Model Grid Derivation (ECMWF_HR, JAPAN_MR, etc.)
  const model = layer?.model || winObj?.model || "ECMWF_HR";
  let elem = "TMP";
  let lvl = "850-500";
  let virtualPath = "";
  let elemName = "";
  let colormap = "TMP";
  const isSLP = isTimeVar && (normVal.includes("SLP") || normVal.includes("PRS"));

  if (isTimeVar) {
    const is48 = normVal.includes("48");
    const dType = isSLP ? (is48 ? "SLP-VARIATION-48H" : "SLP-VARIATION-24H") : (is48 ? "T-VARIATION-48H" : "T-VARIATION-24H");
    lvl = isSLP ? "0" : (layer?.level || winObj?.level || "850");
    const baseElem = isSLP ? "PRMSL" : (lvl === "0" || lvl === 0 ? "TMP_2M" : (layer?.element || "TMP"));
    if (isSLP || lvl === "0" || lvl === 0) {
      virtualPath = `/api/derived/${model}/${baseElem}/${dType}`;
    } else {
      virtualPath = `/api/derived/${model}/${baseElem}/${dType}/${lvl}`;
    }
    elem = dType;
    elemName = isSLP ? (is48 ? "48h SLP Variation" : "24h SLP Variation") : (is48 ? `48h T${lvl} Variation` : `24h T${lvl} Variation`);
    colormap = isSLP ? "SLP_VAR" : "T_VAR";
  } else if (rangeMatch) {
    elem = "TMP";
    lvl = `${rangeMatch[1]}-${rangeMatch[2]}`;
    virtualPath = `/api/derived/${model}/TMP/${lvl}`;
    elemName = `T${lvl} Lapse Rate`;
    colormap = "TMP";
  } else {
    elem = normVal === "K_INDEX" ? "K-INDEX" : normVal;
    virtualPath = `/api/derived/${model}/${elem}`;
    elemName = elem;
    colormap = elem.replace(/-/g, "_");
  }

  const liveLayerId = `contour-${model}-${elem.toLowerCase().replace(/_/g, "-")}-${lvl}`;
  const derivedFrom = layer?.id || `model-${model}`;
  const period = winObj?.period ?? layer?.period ?? 24;

  const { loadWeatherField } = await import("../../services/weatherLoader.js");
  const layerName = `Derived ${elemName} (${model})`;

  await loadWeatherField(
    map,
    model,
    elem,
    lvl,
    period,
    {
      id: liveLayerId,
      name: layerName,
      path: virtualPath,
      colormap,
      derivedFrom,
      groupId: parentGroupId,
      sampleTimes: layer?.sampleTimes,
    },
    winObj
  );

  if (activeGroup?.id) {
    const derivedEntry = {
      id: liveLayerId,
      model,
      element: elem,
      level: lvl,
      name: layerName,
      path: virtualPath,
      type: "contour",
      derivedFrom,
      groupId: parentGroupId,
      render: {
        colormap,
        lineColor: isSLP ? "#58a6ff" : "#f85149",
        lineWidth: 2,
        showFill: Boolean(colormap === "K_INDEX" || colormap === "RH"),
        showLine: true,
        showRaster: false,
        smooth: true,
        smoothIterations: 2,
      },
    };
    upsertDerivedLayerToPreset(parentGroupId || activeGroup.id, derivedEntry);
    syncDerivedLayerToWindowPreset(activeGroup, derivedEntry);
  }
}

export function handleAddContourAction(map, layer, value, winObj) {
  if (isServerDerivedElement(value)) {
    handleDerivedServerContourAction(map, layer, value, winObj);
    return;
  }

  let elem = (value || "SLP").toUpperCase();
  if (elem === "VORT" || elem === "VORTICITY" || elem === "RVOR" || elem === "REL_VOR") elem = "VOR";
  if (elem === "DIVERGENCE") elem = "DIV";
  if (elem === "SPEED" || elem === "WS") elem = "WIND";

  const isWindLayer = (layer?.type === "wind" || layer?.element === "WIND") && layer?.type !== "station";
  if (isWindLayer) {
    const model = layer?.model || winObj?.model || "ECMWF_HR";
    const level =
      layer?.level !== undefined && layer?.level !== null ? layer.level : winObj?.level !== undefined ? winObj.level : 850;
    const liveLayerId = `contour-${model}-${elem.toLowerCase()}-${level}`;

    // If wind vectors are available on layer, cache them for triggerVortDivOverlay
    if (layer?.gridData && layer.gridData.u && layer.gridData.v) {
      if (winObj) {
        winObj.windGridData = layer.gridData;
        const period = winObj.period ?? 24;
        const cycle = winObj.forecastCycle || (layer.file ? layer.file.split(".")[0] : null);
        const file = layer.file || (cycle ? `${cycle}.${String(period).padStart(3, "0")}` : null);
        if (file) {
          setCachedWindGrid(winObj, `${model}/WIND/${level}/${file}`, layer.gridData);
        }
      }
    }

    const activeGroup = winObj?.activeGroup || appState.get("activeGroup");
    const derivedFrom = layer?.id || "wind";
    const parentGroupId =
      getLayerGroupId(layer, activeGroup, getLayersForWindow(winObj)) ||
      layer?.groupId ||
      layer?._sourceGroupId ||
      activeGroup?.focusedGroupId ||
      activeGroup?.id;
    const elemName = elem === "VOR" ? "Relative Vorticity" : elem === "DIV" ? "Divergence" : "Wind Speed";
    const defaultColor = elem === "VOR" ? "#c678dd" : elem === "DIV" ? "#56d4dd" : "#58a6ff";
    const boldValues = elem === "VOR" ? [0, 10] : elem === "DIV" ? [0] : undefined;
    const boldLineWidth = elem === "VOR" || elem === "DIV" ? 4 : undefined;

    const layers = getLayersForWindow(winObj);
    let existingLayer = layers.find((l) => l.id === liveLayerId);

    if (existingLayer) {
      existingLayer.visible = true;
      if (parentGroupId && !existingLayer.groupId) existingLayer.groupId = parentGroupId;
      if (Array.isArray(layer?.sampleTimes) && layer.sampleTimes.length > 0) {
        existingLayer.sampleTimes = [...layer.sampleTimes];
      }
      if (!existingLayer.config) existingLayer.config = {};
      if (existingLayer.config.showLine === undefined) existingLayer.config.showLine = true;
      addOrUpdateLayer(existingLayer, winObj);
      triggerVortDivOverlay(map, existingLayer, winObj);
    } else {
      const newLayer = {
        id: liveLayerId,
        name: `${level ? `${level} hPa ` : ""}Derived ${elemName}`,
        type: "contour",
        element: elem,
        model,
        level,
        visible: true,
        removable: true,
        derivedFrom,
        groupId: parentGroupId,
        sampleTimes: Array.isArray(layer?.sampleTimes) ? [...layer.sampleTimes] : undefined,
        colormap: elem,
        color: defaultColor,
        config: {
          showFill: false,
          showLine: true,
          showRaster: false,
          colormap: elem,
          lineColor: defaultColor,
          lineWidth: 2,
          boldValues,
          boldLineWidth,
          smooth: true,
          smoothIterations: 2,
          opacity: 0.75,
        },
      };
      addOrUpdateLayer(newLayer, winObj);
      triggerVortDivOverlay(map, newLayer, winObj);
    }

    if (activeGroup?.id) {
      const derivedEntry = {
        id: liveLayerId,
        model,
        element: elem,
        level,
        name: `${level ? `${level} hPa ` : ""}Derived ${elemName}`,
        type: "contour",
        derivedFrom,
        groupId: parentGroupId,
        visible: true,
        render: {
          showFill: false,
          showLine: true,
          showRaster: false,
          lineColor: defaultColor,
          colormap: elem,
          lineWidth: 2,
          boldValues,
          boldLineWidth,
          smooth: true,
          smoothIterations: 2,
          opacity: 0.75,
        },
      };
      upsertDerivedLayerToPreset(parentGroupId || activeGroup.id, derivedEntry);
      syncDerivedLayerToWindowPreset(activeGroup, derivedEntry);
    }
    return;
  }

  const geojson = layer?.stationsGeoJSON || getStationGeoJSON(map) || winObj?.stationsGeoJSON || appState.get("stationData");
  if (!geojson || !geojson.features || geojson.features.length < 3) {
    console.warn("[LayerActions] Insufficient station data to generate contour for:", elem);
    notifyError(`Insufficient station data (< 3 stations) to generate ${elem} contour.`);
    return;
  }

  const isUpper =
    layer?.model === "UPPER_AIR" ||
    (layer?.id && layer.id.includes("upper")) ||
    (layer?.name && (layer.name.includes("Sounding") || layer.name.includes("Upper")));

  if (isUpper) {
    const level = layer?.level || winObj?.level || 500;
    import("../../layers/soundingAnalysis.js").then(
      ({ analyzeAndRenderSoundingElementContour, SOUNDING_CONTOUR_CONFIGS }) => {
        const liveLayerId = `contour-sounding-${elem.toLowerCase()}-${level}`;
        const cfg = SOUNDING_CONTOUR_CONFIGS?.[elem];
        const defaultColor =
          cfg?.defaultColor ||
          (elem === "TMP" ? "#f85149" : elem === "VOR" ? "#c678dd" : elem === "DIV" ? "#56d4dd" : "#58a6ff");
        const activeGroup = winObj?.activeGroup || appState.get("activeGroup");
        const stnLayerInGroup =
          activeGroup?.layers?.find((l) => l.type === "station" && l.model === "UPPER_AIR") ||
          activeGroup?.layers?.find((l) => l.type === "station");
        const derivedFrom = layer?.id || stnLayerInGroup?.id || `upperair-obs-${level}`;
        const parentGroupId =
          getLayerGroupId(layer, activeGroup, getLayersForWindow(winObj)) ||
          stnLayerInGroup?.groupId ||
          stnLayerInGroup?._sourceGroupId ||
          activeGroup?.focusedGroupId ||
          activeGroup?.id;
        const isDTD = elem === "DTD";
        const isKinematic = elem === "VOR" || elem === "DIV";
        const contourDefaults = isDTD
          ? { showFill: false, showLine: false, showRaster: true }
          : isKinematic
          ? { showFill: false, showLine: true, showRaster: false }
          : {};

        const res = analyzeAndRenderSoundingElementContour(
          map,
          geojson,
          level,
          elem,
          {
            layerId: liveLayerId,
            lineColor: defaultColor,
            derivedFrom,
            groupId: parentGroupId,
            sampleTimes: layer?.sampleTimes,
            file: layer?.file || winObj?.obsTime,
            obsTime: layer?.obsTime || layer?.file || winObj?.obsTime,
            ...contourDefaults,
          },
          winObj
        );

        if (!res) {
          notifyError(`Insufficient valid wind observations (< 3 stations) to generate ${elem} contour.`);
          return;
        }

        if (activeGroup?.id) {
          const derivedEntry = {
            id: liveLayerId,
            model: "UPPER_AIR",
            element: elem,
            level,
            name: `${level} hPa Derived ${cfg?.name || elem}`,
            type: "contour",
            derivedFrom,
            groupId: parentGroupId,
            render: {
              showFill: false,
              showLine: !isDTD,
              showRaster: isDTD,
              lineColor: defaultColor,
            },
          };
          upsertDerivedLayerToPreset(parentGroupId || activeGroup.id, derivedEntry);
          syncDerivedLayerToWindowPreset(activeGroup, derivedEntry);
        }
        if (isDTD) {
          const renderedLayer = getLayersForWindow(winObj).find((l) => l.id === liveLayerId);
          if (renderedLayer) {
            triggerRasterOverlay(map, renderedLayer, winObj);
            updateLegend(
              elem,
              renderedLayer.colormap || "DTD",
              renderedLayer.gridData?.stats?.min,
              renderedLayer.gridData?.stats?.max,
              winObj
            );
          }
        }
      }
    );
  } else {
    import("../../layers/surfaceAnalysis.js").then(
      ({ analyzeAndRenderSurfaceContours, SURFACE_CONTOUR_CONFIGS }) => {
        const activeGroup = winObj?.activeGroup || appState.get("activeGroup");
        const surfaceStnLayer =
          activeGroup?.layers?.find((l) => l.type === "station" && l.model === "SURFACE") ||
          activeGroup?.layers?.find((l) => l.type === "station");
        const parentLayerId = layer?.id || surfaceStnLayer?.id || "surface-obs";
        const derivedFrom = parentLayerId;
        const parentGroupId =
          getLayerGroupId(layer, activeGroup, getLayersForWindow(winObj)) ||
          surfaceStnLayer?.groupId ||
          surfaceStnLayer?._sourceGroupId ||
          activeGroup?.focusedGroupId ||
          activeGroup?.id;
        const isDefaultParent = !parentLayerId || parentLayerId === "surface-obs" || parentLayerId === "station-surface" || parentLayerId === "surface" || parentLayerId === "default";
        const liveLayerId = !isDefaultParent ? `contour-surface-${elem.toLowerCase()}-${parentLayerId}` : `contour-surface-${elem.toLowerCase()}`;
        const cfg = SURFACE_CONTOUR_CONFIGS?.[elem];
        const defaultColor = cfg?.defaultColor || (elem === "VOR" ? "#c678dd" : elem === "DIV" ? "#56d4dd" : "#58a6ff");
        const isDTD = elem === "DTD";
        const isKinematic = elem === "VOR" || elem === "DIV";
        const contourDefaults = isDTD
          ? { showFill: false, showLine: false, showRaster: true }
          : isKinematic
          ? { showFill: false, showLine: true, showRaster: false }
          : {};

        const res = analyzeAndRenderSurfaceContours(
          map,
          geojson,
          elem,
          {
            layerId: liveLayerId,
            lineColor: defaultColor,
            derivedFrom,
            groupId: parentGroupId,
            sampleTimes: layer?.sampleTimes,
            file: layer?.file || winObj?.obsTime,
            obsTime: layer?.obsTime || layer?.file || winObj?.obsTime,
            ...contourDefaults,
          },
          winObj
        );

        if (!res) {
          notifyError(`Insufficient valid wind observations (< 3 stations) to generate ${elem} contour.`);
          return;
        }

        if (activeGroup?.id) {
          const derivedEntry = {
            id: liveLayerId,
            model: "SURFACE",
            element: elem,
            name: `${layer?.name ? `${layer.name} ` : "Surface "}Derived ${cfg?.name || elem}`,
            type: "contour",
            derivedFrom,
            groupId: parentGroupId,
            render: {
              showFill: false,
              showLine: !isDTD,
              showRaster: isDTD,
              lineColor: defaultColor,
            },
          };
          upsertDerivedLayerToPreset(parentGroupId || activeGroup.id, derivedEntry);
          syncDerivedLayerToWindowPreset(activeGroup, derivedEntry);
        }
        if (isDTD) {
          const renderedLayer = getLayersForWindow(winObj).find((l) => l.id === liveLayerId);
          if (renderedLayer) {
            triggerRasterOverlay(map, renderedLayer, winObj);
            updateLegend(
              elem,
              renderedLayer.colormap || "DTD",
              renderedLayer.gridData?.stats?.min,
              renderedLayer.gridData?.stats?.max,
              winObj
            );
          }
        }
      }
    );
  }
}
