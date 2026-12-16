// configActions.js - Layer configuration change handlers (palette, styles, fills, smoothing)
import {
  setLayerIsobandVisibility,
  setLayerIsolineVisibility,
  setLayerIsolineLabelVisibility,
  setLayerIsobandOpacity,
  setLayerIsolineStyle,
  renderContourLayers,
  getLayerDOMIds,
  updateMapLibreContour,
} from "../../layers/contourLayer.js";
import { getLayerById } from "./layerStore.js";
import { isUpperAirStationLayer } from "./layerDefaults.js";
import { setStationConfig, getStationGeoJSON } from "../../layers/stationLayer.js";
import { setRasterVisibility, getRasterDOMIds } from "../../layers/rasterLayer.js";
import { stopWindAnimation, removeGridWindBarbs } from "../../layers/windLayer.js";
import { appState } from "../../store/appState.js";
import { updateLegend, removeLegend } from "../legend.js";
import { armContourReRender } from "../../services/contourReRender.js";
import {
  triggerIsobandOverlay,
  triggerRasterOverlay,
  triggerWindStreamlines,
  triggerWindBarbs,
  triggerStationStreamlines,
  triggerVortDivOverlay,
} from "../../services/overlayTriggers.js";
import { buildLayerLightingOptions } from "../../services/lightingController.js";
import { getCompensatedGridView } from "../../utils/solarLighting.js";

function getEffectiveGrid(layer, win) {
  if (!layer?.gridData) return null;
  if (!appState.get("lightingCompensation")) return layer.gridData;
  const opts = buildLayerLightingOptions(layer, win, true);
  if (!opts || opts.mode === "none") return layer.gridData;
  return getCompensatedGridView(layer.gridData, opts);
}

function getLightingCompensated(layer, win) {
  if (!appState.get("lightingCompensation")) return false;
  const opts = buildLayerLightingOptions(layer, win, true);
  return Boolean(opts && opts.mode !== "none");
}

const paletteSeq = new Map();

export function handleConfigAction(map, layerId, value, layer, winObj) {
  if (!layer) return;
  if (value && typeof value === "object") {
    // LayerRow already applies this optimistically, but the legacy layer
    // bindings and programmatic actions do not. Keep one authoritative live
    // config so the next timeline reload can snapshot it.
    layer.config = { ...(layer.config || {}), ...value };
  }
  // Write-through to the canonical store object: the caller may hold a stale
  // copy (e.g. Svelte panel array pre-dating an addOrUpdateLayer replace), in
  // which case map-move re-renders (which read the store) would resurrect the
  // old style until the next timeline reload. Sync here so every path agrees.
  if (layer?.id && winObj) {
    try {
      const canonical = getLayerById(layer.id, winObj);
      if (canonical && canonical !== layer) {
        canonical.config = { ...(canonical.config || {}), ...(layer.config || {}) };
        if (layer.color !== undefined) canonical.color = layer.color;
        if (layer.colormap !== undefined) canonical.colormap = layer.colormap;
        if (layer.visible !== undefined) canonical.visible = layer.visible;
        if (layer.gridData !== undefined && canonical.gridData === undefined) {
          canonical.gridData = layer.gridData;
        }
      }
    } catch { /* best-effort */ }
    for (const snapshots of [winObj.layerSnapshots, winObj.derivedContourSnapshots]) {
      if (!Array.isArray(snapshots)) continue;
      const snapshot = snapshots.find((entry) =>
        entry?.id === layer.id ||
        (entry?.type === "station" && layer.type === "station" && (entry?.model === layer.model || (isUpperAirStationLayer(entry) === isUpperAirStationLayer(layer))))
      );
      if (snapshot) {
        snapshot.config = { ...(snapshot.config || {}), ...(layer.config || {}) };
      }
    }

    if (winObj?.activeGroup?.layers && value && typeof value === "object") {
      const presetLayer = winObj.activeGroup.layers.find((candidate) =>
        candidate?.id === layer.id ||
        (candidate?.type === "station" && layer.type === "station" && (candidate?.model === layer.model || (isUpperAirStationLayer(candidate) === isUpperAirStationLayer(layer)))) ||
        (candidate?.model === layer.model && candidate?.element === layer.element &&
          Boolean(candidate?.derivedFrom) === Boolean(layer.derivedFrom) &&
          (candidate?.level === undefined || layer?.level === undefined || candidate.level === layer.level) &&
          (!candidate?.id || candidate.id === layer.id))
      );
      if (presetLayer) {
        presetLayer.config = { ...(presetLayer.config || {}), ...value };
        presetLayer.render = { ...(presetLayer.render || {}), ...value };
      }
    }
  }

  if (
    layer.type === "plugin-geojson" ||
    layer.type === "plugin-wind-barbs" ||
    layer.type === "plugin-image" ||
    layer.type === "plugin-tile"
  ) {
    import("../../plugins/pluginLayerAdapter.js").then(({ applyPluginLayerConfig }) => {
      applyPluginLayerConfig(map, layer, winObj, value);
    });
    return;
  }

  if (layer.type === "pmtiles") {
    if (value.scheme !== undefined) {
      import("../../map/pmtilesLayers.js").then(({ applyBasemapScheme }) => {
        try { applyBasemapScheme(map, value.scheme); } catch {}
      });
      import("../../map/graticule.js").then(({ updateGraticuleScheme }) => {
        try { updateGraticuleScheme(map, value.scheme); } catch {}
      });
    }
    if (value.projection !== undefined) {
      import("../../map/mapInstance.js").then(({ setMapProjection }) => {
        try { setMapProjection(map, value.projection); } catch {}
      });
    }
    if (value.showGraticule !== undefined) {
      if (map.getLayer("graticule-lines")) {
        map.setLayoutProperty("graticule-lines", "visibility", layer.visible && value.showGraticule !== false ? "visible" : "none");
      }
    }
    if (value.showWorld !== undefined) {
      const worldLayers = ["world-fill", "world-boundary"];
      worldLayers.forEach((id) => {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", layer.visible && value.showWorld !== false ? "visible" : "none");
      });
    }
    if (value.showProvinces !== undefined) {
      const provLayers = ["provinces-bg-fill", "provinces-boundary", "provinces-fill", "provinces-detail-boundary"];
      provLayers.forEach((id) => {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", layer.visible && value.showProvinces !== false ? "visible" : "none");
      });
    }
    if (value.showCities !== undefined) {
      const cityLayers = ["citys-fill", "citys-boundary", "county-fill", "county-boundary"];
      cityLayers.forEach((id) => {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", layer.visible && value.showCities !== false ? "visible" : "none");
      });
    }
  } else if (layer.type === "contour" || layer.type === "wind") {
    if (!layer.config) layer.config = {};
    if (value.showFill !== undefined) {
      layer.config.showFill = value.showFill;
      if (value.showFill) {
        layer.config.showRaster = false;
        setRasterVisibility(map, false, layerId);
        triggerIsobandOverlay(map, layer, winObj);
      } else {
        setLayerIsobandVisibility(map, layerId, false);
      }
    }
    if (value.showLine !== undefined) {
      layer.config.showLine = value.showLine;
      const isVisible = layer.visible !== false;
      const { isolineSrcId } = getLayerDOMIds(layerId);
      const lineSrc = map.getSource(isolineSrcId);
      const hasLineFeatures = lineSrc ? (lineSrc._data?.geojson?.features || lineSrc._data?.features || lineSrc.data?.features || []).length > 0 : false;
      if (value.showLine && isVisible && !hasLineFeatures) {
        if (layer.gridData) {
          renderContourLayers(map, getEffectiveGrid(layer, winObj), layer.element || "TMP", {
            ...layer.config,
            layerId,
            showFill: isVisible && Boolean(layer.config?.showFill),
            showLine: true,
            showLabels: isVisible && layer.config?.showLabels !== false,
            viewportBounds: map && typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
          });
        } else {
          triggerIsobandOverlay(map, layer, winObj);
        }
      } else {
        setLayerIsolineVisibility(map, layerId, isVisible && value.showLine, layer.config?.showLabels !== false);
      }
    }
    if (value.showLabels !== undefined) {
      layer.config.showLabels = value.showLabels;
      const isVisible = layer.visible !== false;
      const showLine = layer.config?.showLine !== false;
      const shouldShow = Boolean(isVisible && showLine && value.showLabels);
      const { isolineLabelSrcId, isolineSrcId } = getLayerDOMIds(layerId);
      const labelSrc = map.getSource(isolineLabelSrcId);
      const hasLabelFeatures = labelSrc ? (labelSrc._data?.geojson?.features || labelSrc._data?.features || labelSrc.data?.features || []).length > 0 : false;

      if (shouldShow && !hasLabelFeatures) {
        const lineSrc = map.getSource(isolineSrcId);
        const lineGeo = lineSrc?._data?.geojson || lineSrc?._data || lineSrc?.data;
        if (lineGeo && Array.isArray(lineGeo.features) && lineGeo.features.length > 0) {
          updateMapLibreContour(map, null, lineGeo, {
            ...layer.config,
            layerId,
            showLine,
            showLabels: true,
            visibleIsoline: isVisible && showLine,
            visibleLabel: true,
            preserveIsolines: true,
          });
        } else if (layer.gridData) {
          renderContourLayers(map, getEffectiveGrid(layer, winObj), layer.element || "TMP", {
            ...layer.config,
            layerId,
            showFill: isVisible && Boolean(layer.config?.showFill),
            showLine: isVisible && showLine,
            showLabels: true,
            viewportBounds: map && typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
          });
        }
      } else if (!shouldShow && labelSrc && hasLabelFeatures) {
        labelSrc.setData({ type: "FeatureCollection", features: [] });
      }
      setLayerIsolineLabelVisibility(map, layerId, shouldShow);
    }
    if (value.showRaster !== undefined) {
      layer.config.showRaster = value.showRaster;
      if (value.showRaster && layer.visible) {
        layer.config.showFill = false;
        setLayerIsobandVisibility(map, layerId, false);
        const { rasterLayerId } = getRasterDOMIds(layerId);
        if (map.getLayer(rasterLayerId)) {
          setRasterVisibility(map, true, layerId);
        } else {
          triggerRasterOverlay(map, layer, winObj);
        }
      } else {
        setRasterVisibility(map, false, layerId);
      }
    }

    const effectiveShowFill = value.showFill !== undefined ? value.showFill : Boolean(layer.config?.showFill);
    const effectiveShowRaster = value.showRaster !== undefined ? value.showRaster : Boolean(layer.config?.showRaster);
    const hasShading = Boolean(layer.visible && (effectiveShowFill || effectiveShowRaster));

    if (layer.element && (value.showFill !== undefined || value.showRaster !== undefined || value.showLine !== undefined)) {
      if (!hasShading) {
        removeLegend(layer.id || layer.element, winObj);
      } else {
        const colormap = (layer.colormap && String(layer.colormap).startsWith("palette:"))
          ? layer.colormap
          : (layer.config?.palettePath ? `palette:${layer.id}` : (layer.colormap || layer.element));
        updateLegend(layer.element, colormap, layer.gridData?.stats?.min, layer.gridData?.stats?.max, winObj, {
          layerId: layer.id,
          name: layer.name,
          resolved: layer.resolved,
          status: layer.status,
          isSoftStale: layer.isSoftStale,
          isHardStale: layer.isHardStale,
          isDesync: layer.isDesync,
          lightingCompensated: getLightingCompensated(layer, winObj),
        });
      }
    }
    if (value.opacity !== undefined) {
      setLayerIsobandOpacity(map, layerId, value.opacity);
      const { rasterLayerId } = getRasterDOMIds(layerId);
      if (map.getLayer(rasterLayerId)) {
        map.setPaintProperty(rasterLayerId, "raster-opacity", value.opacity);
      }
      if (layer.type === "image") {
        import("../../layers/imageLayer.js").then(({ setImageLayerOpacity }) => {
          setImageLayerOpacity(map, layerId, value.opacity);
        });
      }
      if (layer.type === "plugin-geojson" || layer.type === "plugin-image" || layer.type === "plugin-tile") {
        import("../../plugins/pluginLayerAdapter.js").then(({ setPluginLayerOpacity }) => {
          setPluginLayerOpacity(map, layer, value.opacity);
        });
      }
    }
    if (
      value.lineWidth !== undefined ||
      value.lineColor !== undefined ||
      value.boldValues !== undefined ||
      value.boldLineWidth !== undefined ||
      value.labelSize !== undefined
    ) {
      // Keep the list dot + loader fallback (existingLayer.color) in sync:
      // the Svelte row only patches layer.config, so without this a lineColor
      // change would be overwritten by the stale layer.color on next chip.
      if (value.lineColor !== undefined) {
        layer.color = value.lineColor;
        // `layer` can be a Svelte proxy while the layer store keeps the raw
        // object. Update the raw mirror after applying the patch as well.
        try {
          const canonical = getLayerById(layerId, winObj);
          if (canonical) {
            canonical.color = value.lineColor;
            canonical.config = { ...(canonical.config || {}), lineColor: value.lineColor };
          }
        } catch {}
      }
      setLayerIsolineStyle(map, layerId, {
        lineWidth: value.lineWidth ?? layer.config?.lineWidth,
        lineColor: value.lineColor ?? layer.config?.lineColor,
        boldLineWidth: value.boldLineWidth ?? layer.config?.boldLineWidth,
        labelSize: value.labelSize ?? layer.config?.labelSize,
        ...(value.boldValues !== undefined ? { boldValues: value.boldValues ?? layer.config?.boldValues } : {}),
      });
    }

    if (
      (value.smooth !== undefined || value.interval !== undefined || value.levels !== undefined) &&
      layer.type === "contour"
    ) {
      const isUpper = layer.model === "UPPER_AIR" || (layer.id && layer.id.startsWith("contour-sounding-"));
      const isSurface =
        layer.model === "SURFACE" ||
        layer.model === "SURFACE_ANALYSIS" ||
        (layer.id && layer.id.startsWith("contour-surface-"));
      const isNwpKinematic =
        (layer.element === "VOR" || layer.element === "DIV" || (layer.element === "WIND" && layer.type === "contour")) &&
        !isUpper &&
        !isSurface;

      const levels = value.levels !== undefined ? value.levels : (layer.config?.levels ?? null);
      if (value.interval !== undefined) {
        layer.config.interval = value.interval;
      }
      layer.config.levels = levels;

      const smooth = value.smooth !== undefined ? value.smooth : (layer.config?.smooth !== false);

      if (isUpper || isSurface) {
        const parentId = layer.derivedFrom;
        const parentStn = parentId ? getLayerById(parentId, winObj) : null;
        const geojson = layer?.stationsGeoJSON || parentStn?.stationsGeoJSON || getStationGeoJSON(map) || winObj?.stationsGeoJSON || appState.get("stationData");
        if (geojson && geojson.features && geojson.features.length >= 3) {
          if (isUpper) {
            const level = layer.level || winObj?.level || 500;
            import("../../layers/soundingAnalysis.js").then(({ analyzeAndRenderSoundingElementContour }) => {
              analyzeAndRenderSoundingElementContour(
                map,
                geojson,
                level,
                layer.element,
                { ...layer.config, layerId, derivedFrom: parentId, smooth, levels },
                winObj
              );
            });
          } else {
            import("../../layers/surfaceAnalysis.js").then(({ analyzeAndRenderSurfaceContours }) => {
              analyzeAndRenderSurfaceContours(
                map,
                geojson,
                layer.element,
                { ...layer.config, layerId, derivedFrom: parentId, smooth, levels },
                winObj
              );
            });
          }
        }
      } else if (isNwpKinematic) {
        triggerVortDivOverlay(map, layer, winObj);
      } else if (layer.gridData) {
        renderContourLayers(map, getEffectiveGrid(layer, winObj), layer.element || "TMP", {
          ...layer.config,
          layerId,
          levels,
          smooth,
          showFill: layer.visible && layer.config?.showFill,
          showLine: layer.visible && layer.config?.showLine,
          showLabels: layer.visible && layer.config?.showLabels !== false,
          opacity: layer.config?.opacity,
          lineColor: layer.config?.lineColor,
          lineWidth: layer.config?.lineWidth,
          boldValues: layer.config?.boldValues,
          boldLineWidth: layer.config?.boldLineWidth,
          colormap: (layer.colormap && String(layer.colormap).startsWith("palette:"))
            ? layer.colormap
            : (layer.config?.palettePath ? `palette:${layer.id}` : (layer.colormap || layer.element || "TMP")),
          viewportBounds: map && typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
        });
        armContourReRender(map, layer, winObj);
      }
    }

    if (value.showWind !== undefined) {
      if (value.showWind && layer.visible) {
        triggerWindStreamlines(map, layer, winObj);
      } else {
        stopWindAnimation(map);
      }
    }

    if (value.showBarbs !== undefined) {
      if (value.showBarbs && layer.visible) {
        triggerWindBarbs(map, layer, winObj);
      } else {
        removeGridWindBarbs(map);
      }
    }

    // Palette change: load the XML palette file and update the live colormap for this layer
    if (value.palettePath !== undefined) {
      const elem = (layer.element || (layer.type === "wind" ? "WIND" : "TMP")).toUpperCase();
      const effId = layer.id || layerId;
      if (!value.palettePath) {
        layer.colormap = null;
        if (!layer.config) layer.config = {};
        layer.config.palettePath = null;
        const canonical = getLayerById(effId, winObj);
        if (canonical) {
          canonical.colormap = null;
          if (!canonical.config) canonical.config = {};
          canonical.config.palettePath = null;
        }
        const isDerivedObsGrid =
          layer.model === "UPPER_AIR" ||
          layer.model === "SURFACE" ||
          layer.model === "SURFACE_ANALYSIS" ||
          (effId && (String(effId).startsWith("contour-sounding-") || String(effId).startsWith("contour-surface-")));
        if (layer.type === "contour" && layer.gridData) {
          renderContourLayers(map, getEffectiveGrid(layer, winObj), elem, {
            ...layer.config,
            layerId: effId,
            colormap: elem,
            showFill: layer.visible && layer.config?.showFill !== false,
            showLine: layer.visible && layer.config?.showLine !== false,
            showLabels: layer.visible && layer.config?.showLabels !== false,
            opacity: layer.config?.opacity ?? 0.75,
            lineColor: layer.config?.lineColor,
            lineWidth: layer.config?.lineWidth,
            boldValues: layer.config?.boldValues,
            boldLineWidth: layer.config?.boldLineWidth,
            smooth: isDerivedObsGrid ? false : layer.config?.smooth,
            smoothIterations: layer.config?.smoothIterations,
            labelSize: layer.config?.labelSize,
            viewportBounds: map && typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
          });
          armContourReRender(map, layer, winObj);
          const hasShad = layer.visible !== false && (Boolean(layer.config?.showFill) || Boolean(layer.config?.showRaster));
          if (hasShad) {
            updateLegend(elem, elem, layer.gridData?.stats?.min, layer.gridData?.stats?.max, winObj, {
              layerId: effId,
              name: layer.name,
              resolved: layer.resolved,
              status: layer.status,
              isSoftStale: layer.isSoftStale,
              isHardStale: layer.isHardStale,
              isDesync: layer.isDesync,
              lightingCompensated: getLightingCompensated(layer, winObj),
            });
          } else {
            removeLegend(effId || elem, winObj);
          }
        } else if (layer.type === "wind") {
          if (layer.config?.showRaster && layer.visible) {
            triggerRasterOverlay(map, layer, winObj);
          }
          const hasShad = layer.visible !== false && Boolean(layer.config?.showRaster);
          if (hasShad) {
            updateLegend("WIND", "WIND", 0, undefined, winObj, {
              layerId: effId,
              name: layer.name,
              resolved: layer.resolved,
              status: layer.status,
              isSoftStale: layer.isSoftStale,
              isHardStale: layer.isHardStale,
              isDesync: layer.isDesync,
            });
          } else {
            removeLegend(effId || "WIND", winObj);
          }
        }
        if (layer.config?.showRaster && layer.visible && layer.type !== "wind") {
          triggerRasterOverlay(map, layer, winObj);
        }
      } else {
        // Split-mode correctness: two windows routinely share a layer id, so
        // a global layer.id sequence would discard a sibling window's palette
        // load as "stale". Scope the in-flight guard per window instead.
        const paletteGuardKey = winObj?.id ? `${winObj.id}::${effId}` : effId;
        const seq = (paletteSeq.get(paletteGuardKey) || 0) + 1;
        paletteSeq.set(paletteGuardKey, seq);
        const mySeq = seq;
        const capturedPath = value.palettePath;
        import("../../utils/paletteLoader.js").then(({ loadXMLPalette }) => {
          loadXMLPalette(capturedPath).then((stops) => {
            if (mySeq !== paletteSeq.get(paletteGuardKey)) return;
            if (!stops) return;
            import("../../utils/colormaps.js").then(({ setColormaps, COLORMAPS }) => {
              if (mySeq !== paletteSeq.get(paletteGuardKey)) return;
              try {
                const key = `palette:${effId}`;
                setColormaps({ ...COLORMAPS, [key]: stops, [capturedPath]: stops });
                layer.colormap = key;
                if (!layer.config) layer.config = {};
                layer.config.palettePath = capturedPath;

                const canonical = getLayerById(effId, winObj);
                if (canonical) {
                  canonical.colormap = key;
                  if (!canonical.config) canonical.config = {};
                  canonical.config.palettePath = capturedPath;
                }

                const isUpper = layer.model === "UPPER_AIR" || (effId && String(effId).startsWith("contour-sounding-"));
                const isSurface =
                  layer.model === "SURFACE" ||
                  layer.model === "SURFACE_ANALYSIS" ||
                  (effId && String(effId).startsWith("contour-surface-"));
                const isNwpKinematic =
                  (elem === "VOR" || elem === "DIV" || (elem === "WIND" && layer.type === "contour")) &&
                  !isUpper &&
                  !isSurface;
                if (isNwpKinematic) {
                  triggerVortDivOverlay(map, layer, winObj);
                } else if (layer.type === "contour" && layer.gridData) {
                  renderContourLayers(map, getEffectiveGrid(layer, winObj), elem, {
                    ...layer.config,
                    layerId: effId,
                    colormap: key,
                    showFill: layer.visible && layer.config?.showFill !== false,
                    showLine: layer.visible && layer.config?.showLine !== false,
                    showLabels: layer.visible && layer.config?.showLabels !== false,
                    opacity: layer.config?.opacity ?? 0.75,
                    lineColor: layer.config?.lineColor,
                    lineWidth: layer.config?.lineWidth,
                    boldValues: layer.config?.boldValues,
                    boldLineWidth: layer.config?.boldLineWidth,
                    smooth: (isSurface || isUpper) ? false : layer.config?.smooth,
                    smoothIterations: layer.config?.smoothIterations,
                    labelSize: layer.config?.labelSize,
                    viewportBounds: map && typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
                  });
                  armContourReRender(map, layer, winObj);
                  const hasShad = layer.visible !== false && (Boolean(layer.config?.showFill) || Boolean(layer.config?.showRaster));
                  if (hasShad) {
                    updateLegend(elem, key, layer.gridData?.stats?.min, layer.gridData?.stats?.max, winObj, {
                      layerId: effId,
                      name: layer.name,
                      resolved: layer.resolved,
                      status: layer.status,
                      isSoftStale: layer.isSoftStale,
                      isHardStale: layer.isHardStale,
                      isDesync: layer.isDesync,
                      lightingCompensated: getLightingCompensated(layer, winObj),
                    });
                  } else {
                    removeLegend(effId || elem, winObj);
                  }
                } else if (layer.type === "wind") {
                  if (layer.config?.showRaster && layer.visible) {
                    triggerRasterOverlay(map, layer, winObj);
                  }
                  const hasShad = layer.visible !== false && Boolean(layer.config?.showRaster);
                  if (hasShad) {
                    updateLegend("WIND", key, 0, undefined, winObj, {
                      layerId: effId,
                      name: layer.name,
                      resolved: layer.resolved,
                      status: layer.status,
                      isSoftStale: layer.isSoftStale,
                      isHardStale: layer.isHardStale,
                      isDesync: layer.isDesync,
                    });
                  } else {
                    removeLegend(effId || "WIND", winObj);
                  }
                }
                if (layer.config?.showRaster && layer.visible && !isNwpKinematic && layer.type !== "wind") {
                  triggerRasterOverlay(map, layer, winObj);
                }
                armContourReRender(map, layer, winObj);
              } catch {}
            });
          });
        });
      }
    }

    // Colormap change: update colormap and legend directly
    if (value.colormap !== undefined) {
      const elem = (layer.element || (layer.type === "wind" ? "WIND" : "TMP")).toUpperCase();
      const effId = layer.id || layerId;
      const targetColormap = value.colormap || elem;
      layer.colormap = targetColormap;
      if (!layer.config) layer.config = {};
      layer.config.colormap = targetColormap;
      const canonical = getLayerById(effId, winObj);
      if (canonical) {
        canonical.colormap = targetColormap;
        if (!canonical.config) canonical.config = {};
        canonical.config.colormap = targetColormap;
      }
      if (layer.type === "contour" && layer.gridData) {
        renderContourLayers(map, getEffectiveGrid(layer, winObj), elem, {
          ...layer.config,
          layerId: effId,
          colormap: targetColormap,
          showFill: layer.visible && layer.config?.showFill !== false,
          showLine: layer.visible && layer.config?.showLine !== false,
          showLabels: layer.visible && layer.config?.showLabels !== false,
          opacity: layer.config?.opacity ?? 0.75,
          lineColor: layer.config?.lineColor,
          lineWidth: layer.config?.lineWidth,
          boldValues: layer.config?.boldValues,
          boldLineWidth: layer.config?.boldLineWidth,
          smooth: layer.config?.smooth,
          smoothIterations: layer.config?.smoothIterations,
          labelSize: layer.config?.labelSize,
          viewportBounds: map && typeof map.getBounds === "function" ? map.getBounds().toArray() : null,
        });
        armContourReRender(map, layer, winObj);
        const hasShad = layer.visible !== false && (Boolean(layer.config?.showFill) || Boolean(layer.config?.showRaster));
        if (hasShad) {
          updateLegend(elem, targetColormap, layer.gridData?.stats?.min, layer.gridData?.stats?.max, winObj, {
            layerId: effId,
            name: layer.name,
            resolved: layer.resolved,
            status: layer.status,
            isSoftStale: layer.isSoftStale,
            isHardStale: layer.isHardStale,
            isDesync: layer.isDesync,
            lightingCompensated: getLightingCompensated(layer, winObj),
          });
        } else {
          removeLegend(effId || elem, winObj);
        }
      } else if (layer.type === "wind") {
        if (layer.config?.showRaster && layer.visible) {
          triggerRasterOverlay(map, layer, winObj);
        }
        const hasShad = layer.visible !== false && Boolean(layer.config?.showRaster);
        if (hasShad) {
          updateLegend("WIND", targetColormap, 0, undefined, winObj, {
            layerId: effId,
            name: layer.name,
            resolved: layer.resolved,
            status: layer.status,
            isSoftStale: layer.isSoftStale,
            isHardStale: layer.isHardStale,
            isDesync: layer.isDesync,
          });
        } else {
          removeLegend(effId || "WIND", winObj);
        }
      }
      if (layer.config?.showRaster && layer.visible && layer.type !== "wind") {
        triggerRasterOverlay(map, layer, winObj);
      }
    }
  } else if (layer.type === "station") {
    setStationConfig(map, value, layerId || layer?.id);
    if (value.showStreamlines !== undefined) {
      if (value.showStreamlines && layer.visible) {
        triggerStationStreamlines(map, layer, winObj);
      } else {
        stopWindAnimation(map);
      }
    }
  } else if (layer.type === "tlogp") {
    import("../../layers/tlogp/tlogpLayer.js").then(({ tlogpController }) => {
      if (value.stationId !== undefined) tlogpController.setStation(value.stationId, winObj, map);
      if (value.parcelLevel !== undefined) tlogpController.setParcelLevel(value.parcelLevel, null, winObj);
      const flags = {};
      ["showTemp", "showDewpoint", "showWind", "showParcel", "showDryAdiabats", "showMoistAdiabats", "showMixingRatio"].forEach((key) => {
        if (value[key] !== undefined) flags[key] = Boolean(value[key]);
      });
      if (Object.keys(flags).length && tlogpController.panel?.canvasRenderer) {
        tlogpController.panel.canvasRenderer.setOptions(flags);
      }
    });
  } else if (layer.type === "timeheight") {
    import("../../layers/timeheight/timeHeightLayer.js").then(({ timeHeightController }) => {
      const state = timeHeightController._getState(winObj);
      if (value.lon !== undefined || value.lat !== undefined) {
        timeHeightController.setPoint(value.lon ?? state.activePoint.lon, value.lat ?? state.activePoint.lat, winObj, map);
      }
      if (value.startHour !== undefined || value.endHour !== undefined || value.stepHours !== undefined) {
        timeHeightController.setRange(value.startHour ?? state.startHour, value.endHour ?? state.endHour, value.stepHours ?? state.stepHours, winObj);
      }
      if (value.initCycle !== undefined) timeHeightController.setCycle(value.initCycle, winObj);
      if (value.timeDirection !== undefined) timeHeightController.setTimeDirection(value.timeDirection, winObj);
      const flags = {};
      [["showRH", "showRH"], ["showTemp", "showTemp"], ["showVVel", "showVVel"], ["showWind", "showWind"]].forEach(([key, target]) => {
        if (value[key] !== undefined) flags[target] = Boolean(value[key]);
      });
      if (value.showGridPointMarker !== undefined) timeHeightController.setHighlightVisible(map, Boolean(value.showGridPointMarker));
      if (Object.keys(flags).length) state.panel?.canvasRenderer?.setOptions(flags);
    });
  } else if (layer.type === "lineheight") {
    import("../../layers/lineprofile/lineProfileLayer.js").then(({ lineHeightController }) => {
      const state = lineHeightController._getState(winObj);
      if (value.lon0 !== undefined || value.lat0 !== undefined || value.lon1 !== undefined || value.lat1 !== undefined || value.npoints !== undefined) {
        lineHeightController.setLine(
          { lon: value.lon0 ?? state.line.a.lon, lat: value.lat0 ?? state.line.a.lat },
          { lon: value.lon1 ?? state.line.b.lon, lat: value.lat1 ?? state.line.b.lat },
          value.npoints ?? state.npoints,
          winObj
        );
      }
      if (value.flipDirection !== undefined) lineHeightController.setFlip(value.flipDirection, winObj);
      if (value.initCycle !== undefined) lineHeightController.setCycle(value.initCycle, winObj);
      const flags = {};
      ["showRH", "showTemp", "showVVel", "showWind"].forEach((key) => {
        if (value[key] !== undefined) flags[key] = Boolean(value[key]);
      });
      if (Object.keys(flags).length) state.panel?.canvasRenderer?.setOptions(flags);
    });
  } else if (layer.type === "hovmoller") {
    import("../../layers/lineprofile/lineProfileLayer.js").then(({ hovmollerController }) => {
      const state = hovmollerController._getState(winObj);
      if (value.lon0 !== undefined || value.lat0 !== undefined || value.lon1 !== undefined || value.lat1 !== undefined || value.npoints !== undefined) {
        hovmollerController.setLine(
          { lon: value.lon0 ?? state.line.a.lon, lat: value.lat0 ?? state.line.a.lat },
          { lon: value.lon1 ?? state.line.b.lon, lat: value.lat1 ?? state.line.b.lat },
          value.npoints ?? state.npoints,
          winObj
        );
      }
      if (value.startHour !== undefined || value.endHour !== undefined || value.stepHours !== undefined) {
        hovmollerController.setSpan(value.startHour ?? state.startHour, value.endHour ?? state.endHour, value.stepHours ?? state.stepHours, winObj);
      }
      if (value.level !== undefined) hovmollerController.setLevel(value.level, winObj);
      if (value.initCycle !== undefined) hovmollerController.setCycle(value.initCycle, winObj);
      if (value.axisSwap !== undefined) hovmollerController.setAxisSwap(value.axisSwap, winObj);
      if (value.timeDir !== undefined) hovmollerController.setTimeDir(value.timeDir, winObj);
      const flags = {};
      ["showRH", "showTemp", "showVVel", "showWind"].forEach((key) => {
        if (value[key] !== undefined) flags[key] = Boolean(value[key]);
      });
      if (Object.keys(flags).length) state.panel?.canvasRenderer?.setOptions(flags);
    });
  }
}
