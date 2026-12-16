// stationWindGrid.js - Objective analysis to generate regular 2D (U, V) grid from sparse station winds
import { WIND_QC_BOUNDS } from "./qcBounds.js";

// Generate regular 2D (U, V) grid from sparse observation stations (Surface or Upper-Air)
export function generateStationWindGrid(stationsGeoJSON, level = null) {
  if (!stationsGeoJSON || !stationsGeoJSON.features || stationsGeoJSON.features.length < 3) {
    return null;
  }

  const numLvl = Number(level);
  const maxAllowedWs = (numLvl && WIND_QC_BOUNDS[numLvl]) ? WIND_QC_BOUNDS[numLvl][1] : 140;

  const points = [];
  const uVals = [];
  const vVals = [];

  for (const f of stationsGeoJSON.features) {
    if (!f.geometry || !f.geometry.coordinates) continue;
    const [lon, lat] = f.geometry.coordinates;
    const p = f.properties || {};

    let ws = null;
    const wsKeys = ["wind_speed", "windSpeed", "ws", "WIN_S_Avg", "WIN_S", "FF", "ff", "speed"];
    for (const k of wsKeys) {
      const v = p[k];
      if (v !== undefined && v !== null && v !== "" && v !== -9999 && v !== "-9999") {
        const num = typeof v === "number" ? v : parseFloat(v);
        if (!isNaN(num) && num >= 0 && num <= 900) {
          ws = num;
          break;
        }
      }
    }

    let wd = null;
    const wdKeys = ["wind_dir", "windDir", "wd", "WIN_D_Avg", "WIN_D", "DD", "dd", "dir"];
    for (const k of wdKeys) {
      const v = p[k];
      if (v !== undefined && v !== null && v !== "" && v !== -9999 && v !== "-9999") {
        const num = typeof v === "number" ? v : parseFloat(v);
        if (!isNaN(num) && num >= 0 && num <= 360) {
          wd = num;
          break;
        }
      }
    }

    // QC: reject speeds exceeding physical limits for level
    if (ws !== null && (ws < 0 || ws > maxAllowedWs)) {
      ws = null;
    }

    let u = null;
    let v = null;
    if (typeof p.u === "number" && typeof p.v === "number" && !isNaN(p.u) && !isNaN(p.v)) {
      u = p.u;
      v = p.v;
    } else if (ws !== null) {
      if (ws < 0.5) {
        // Calm wind: (u, v) = (0, 0)
        u = 0;
        v = 0;
      } else if (wd !== null && wd >= 0 && wd <= 360) {
        const rad = (wd * Math.PI) / 180;
        u = -ws * Math.sin(rad);
        v = -ws * Math.cos(rad);
      }
    }

    if (u !== null && v !== null && !isNaN(u) && !isNaN(v)) {
      points.push([lon, lat]);
      uVals.push(u);
      vVals.push(v);
    }
  }

  const numPts = points.length;
  if (numPts < 3) return null;

  // Single pass coordinate extraction and bounding box computation
  let rawMinLon = Infinity, rawMaxLon = -Infinity;
  let rawMinLat = Infinity, rawMaxLat = -Infinity;
  const ptX = new Float64Array(numPts);
  const ptY = new Float64Array(numPts);

  for (let i = 0; i < numPts; i++) {
    const px = points[i][0];
    const py = points[i][1];
    ptX[i] = px;
    ptY[i] = py;
    if (px < rawMinLon) rawMinLon = px;
    if (px > rawMaxLon) rawMaxLon = px;
    if (py < rawMinLat) rawMinLat = py;
    if (py > rawMaxLat) rawMaxLat = py;
  }

  const margin = 1.0;
  let minLon = Math.max(-180, Math.floor(rawMinLon - margin));
  let maxLon = Math.min(180, Math.ceil(rawMaxLon + margin));
  let minLat = Math.max(-85, Math.floor(rawMinLat - margin));
  let maxLat = Math.min(85, Math.ceil(rawMaxLat + margin));

  if (maxLon - minLon < 1.0) maxLon = Math.min(180, minLon + 1.0);
  if (maxLat - minLat < 1.0) maxLat = Math.min(85, minLat + 1.0);

  const MAX_WIND_CELLS = 25000;
  let dDeg = 1.0;
  const spanLon = maxLon - minLon;
  const spanLat = maxLat - minLat;
  const estCells = (spanLon / dDeg + 1) * (spanLat / dDeg + 1);
  if (estCells > MAX_WIND_CELLS) {
    dDeg = Math.max(1.0, Math.ceil(Math.sqrt((spanLon * spanLat) / MAX_WIND_CELLS) * 2) / 2);
  }

  const x = [];
  for (let lon = minLon; lon <= maxLon + 1e-6; lon += dDeg) x.push(Math.round(lon * 100) / 100);
  const y = [];
  for (let lat = minLat; lat <= maxLat + 1e-6; lat += dDeg) y.push(Math.round(lat * 100) / 100);

  const nCols = x.length;
  const nRows = y.length;
  const uGrid = new Float32Array(nCols * nRows);
  const vGrid = new Float32Array(nCols * nRows);

  if (numPts > 200) {
    // Spatial-bucketed IDW for large/global station networks: fast O(grid) and
    // prevents far-away stations on the other side of the globe bleeding into empty oceans.
    const searchRadius = 12.0;
    const searchRadiusSq = searchRadius * searchRadius;
    const bucketSize = searchRadius;
    const buckets = new Map();
    for (let i = 0; i < numPts; i++) {
      const bx = Math.floor(ptX[i] / bucketSize);
      const by = Math.floor(ptY[i] / bucketSize);
      const key = (bx << 16) | (by & 0xffff);
      let b = buckets.get(key);
      if (!b) {
        b = [];
        buckets.set(key, b);
      }
      b.push(i);
    }

    for (let r = 0; r < nRows; r++) {
      const lat = y[r];
      const by = Math.floor(lat / bucketSize);
      const rowOffset = r * nCols;

      for (let c = 0; c < nCols; c++) {
        const lon = x[c];
        const bx = Math.floor(lon / bucketSize);
        let weightSum = 0;
        let uSum = 0;
        let vSum = 0;
        let exactHit = false;

        for (let dbx = -1; dbx <= 1 && !exactHit; dbx++) {
          for (let dby = -1; dby <= 1 && !exactHit; dby++) {
            const b = buckets.get(((bx + dbx) << 16) | ((by + dby) & 0xffff));
            if (!b) continue;
            for (let k = 0; k < b.length; k++) {
              const i = b[k];
              const dLon = lon - ptX[i];
              const dLat = lat - ptY[i];
              const distSq = dLon * dLon + dLat * dLat;
              if (distSq > searchRadiusSq) continue;
              if (distSq < 0.0001) {
                weightSum = 1;
                uSum = uVals[i];
                vSum = vVals[i];
                exactHit = true;
                break;
              }
              const w = 1.0 / (distSq + 0.5);
              weightSum += w;
              uSum += uVals[i] * w;
              vSum += vVals[i] * w;
            }
          }
        }

        const idx = rowOffset + c;
        if (weightSum > 0) {
          uGrid[idx] = uSum / weightSum;
          vGrid[idx] = vSum / weightSum;
        } else {
          uGrid[idx] = NaN;
          vGrid[idx] = NaN;
        }
      }
    }
  } else {
    const dySq = new Float64Array(numPts);

    for (let r = 0; r < nRows; r++) {
      const lat = y[r];
      const rowOffset = r * nCols;

      // Hoist lat distance calculation outside column loop
      for (let i = 0; i < numPts; i++) {
        const dLat = lat - ptY[i];
        dySq[i] = dLat * dLat;
      }

      for (let c = 0; c < nCols; c++) {
        const lon = x[c];
        let weightSum = 0;
        let uSum = 0;
        let vSum = 0;

        for (let i = 0; i < numPts; i++) {
          const dLon = lon - ptX[i];
          const distSq = dLon * dLon + dySq[i];
          if (distSq < 0.0001) {
            weightSum = 1;
            uSum = uVals[i];
            vSum = vVals[i];
            break;
          }
          const w = 1.0 / (distSq + 0.5);
          weightSum += w;
          uSum += uVals[i] * w;
          vSum += vVals[i] * w;
        }

        const idx = rowOffset + c;
        uGrid[idx] = weightSum > 0 ? uSum / weightSum : 0;
        vGrid[idx] = weightSum > 0 ? vSum / weightSum : 0;
      }
    }
  }

  return {
    header: {
      start_lon: x[0],
      end_lon: x[nCols - 1],
      start_lat: y[0],
      end_lat: y[nRows - 1],
      n_lon: nCols,
      n_lat: nRows,
      d_lon: dDeg,
      d_lat: dDeg,
    },
    u: uGrid,
    v: vGrid,
  };
}
