// lyqx_rain_service.test.js - Unit & integration tests for server/plugins/lyqx-rain-service/

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  buildQueryURL,
  buildSnowDepthURL,
  computeSnowDepthTime,
  parseStationRecords,
  parseSnowDepthMap,
  buildLuoyangReport,
  getWindLevel,
} from "../../../server/plugins/lyqx-rain-service/serviceCore.js";
import {
  initPlugins,
  executePluginPreset,
  setPluginModuleImporter,
  shutdownAllPluginsForTests,
} from "../../src/plugins/pluginHost.js";
import {
  getPluginPresets,
  resetPluginRegistryForTests,
} from "../../src/plugins/pluginRegistryCore.js";
import { getLayersForWindow, clearWindowWeatherLayers } from "../../src/ui/layerControl.js";
import { getPluginWindBarbsController } from "../../src/plugins/pluginWindBarbs.js";
import { buildLegendItems, clearLegends } from "../../src/ui/legend.js";
import { getCurrentActiveWinId, setCurrentActiveWinId } from "../../src/lib/stores/layersCore.js";

function makeZDZRow({ id, name, lon, lat, city = "洛阳市", county = "洛龙区", val, dir = null, occurTime = null }) {
  const row = new Array(28).fill(null);
  row[0] = id;
  row[1] = name;
  row[4] = lon;
  row[5] = lat;
  row[8] = 150;
  row[11] = "河南省";
  row[12] = city;
  row[13] = county;
  row[25] = val;
  row[26] = dir;
  row[27] = occurTime;
  return row;
}

function makeResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

function createMockMap() {
  const sources = new Map();
  const layers = new Map();
  return {
    getContainer: () => null,
    getSource: (id) => sources.get(id) || null,
    addSource: (id, def) => {
      const src = { ...def, _data: def.data, setData(d) { this.data = d; this._data = d; } };
      sources.set(id, src);
    },
    removeSource: (id) => sources.delete(id),
    getLayer: (id) => layers.get(id) || null,
    addLayer: (def) => layers.set(def.id, def),
    removeLayer: (id) => layers.delete(id),
    getBounds: () => ({ toArray: () => [[111, 33.5], [113.5, 35.5]] }),
    getZoom: () => 8,
    getStyle: () => ({ layers: Array.from(layers.values()), sources: Object.fromEntries(sources.entries()) }),
    on: () => {},
    off: () => {},
    flyTo: () => {},
    setLayoutProperty: () => {},
    setPaintProperty: () => {},
  };
}

describe("lyqx-rain-service plugin", () => {
  let originalFetch;
  let originalActiveWinId;
  let win;
  let map;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalActiveWinId = getCurrentActiveWinId();
    map = createMockMap();
    win = { id: "win-lyqx-test", winIdx: 0, loadSeq: 1, layers: [], map };
  });

  afterEach(async () => {
    await shutdownAllPluginsForTests();
    resetPluginRegistryForTests();
    clearWindowWeatherLayers(win);
    clearLegends(win);
    setCurrentActiveWinId(originalActiveWinId);
    globalThis.fetch = originalFetch;
  });

  it("builds valid 一体化 1.0 (v2021) and 2.0 (v2025) query URLs for all elements & snow depth", () => {
    const uRain21 = buildQueryURL({
      apiVersion: "v2021",
      statType: "rainsum",
      collectionCode: "henan_county",
      beginTime: "2026-08-06 08:00",
      endTime: "2026-08-07 08:00",
      ts: 123,
    });
    expect(uRain21).toContain("http://172.18.152.105:10003/Weather/ZDZ");
    expect(decodeURIComponent(uRain21)).toContain("ZDZ.GetRainSumByCollectionCodeAndTimeRange|1|String;onehour|String;henan_county|DateTime;2026-08-06 08:00:00|DateTime;2026-08-07 08:00:00");

    const uWind25 = buildQueryURL({
      apiVersion: "v2025",
      statType: "windexmax",
      collectionCode: "henan_area",
      beginTime: "2026-08-06 08:00",
      endTime: "2026-08-07 08:00",
      ts: 123,
    });
    expect(uWind25).toContain("http://172.18.152.108:10005/weather/zdz/zdz/complex/GetDataByCollectionCodeAndWeatherKeysAndTimeRanges_v3");
    expect(uWind25).toContain("weatherKeys=wind_exmax");
    expect(uWind25).toContain("collectionCode=henan_area");

    const uTempMin25 = buildQueryURL({
      apiVersion: "v2025",
      statType: "tempmin",
      collectionCode: "henan_county",
      beginTime: "2026-01-06 08:00",
      endTime: "2026-01-07 08:00",
      ts: 123,
    });
    expect(uTempMin25).toContain("weatherKeys=airtemp_min,qc_airtemp_min");

    // snowsum falls back to v2021 endpoint cleanly
    const uSnow25 = buildQueryURL({
      apiVersion: "v2025",
      statType: "snowsum",
      collectionCode: "henan_county",
      beginTime: "2026-01-06 08:00",
      endTime: "2026-01-07 08:00",
      ts: 123,
    });
    expect(uSnow25).toContain("http://172.18.152.105:10003/Weather/ZDZ");

    const snowT = computeSnowDepthTime("2026-01-07 08:30", "8");
    expect(snowT).toBe("2026-01-07 08:00:00");
    expect(buildSnowDepthURL({ apiVersion: "v2025", snowTime: snowT, ts: 1 })).toContain("weatherKeys=snowdepth_current");
  });

  it("parses ZDZ station payloads (dedup, county normalize, JSONP) and generates Luoyang rain/wind/temp reports", () => {
    const rainFields = new Array(28).fill("");
    rainFields[25] = "RAIN_SUM_VALUE";

    const payload1 = {
      FieldName: rainFields,
      Rows: [
        makeZDZRow({ id: "O4854", name: "市气象局", lon: 112.45, lat: 34.62, county: "洛龙区", val: 18.2 }),
        makeZDZRow({ id: "57071", name: "孟津", lon: 112.44, lat: 34.82, county: "孟津县", val: 12.6 }),
        makeZDZRow({ id: "57076", name: "偃师", lon: 112.78, lat: 34.72, county: "偃师市", val: 55.4 }),
        makeZDZRow({ id: "99999", name: "郑州", lon: 113.65, lat: 34.76, city: "郑州市", county: "金水区", val: 88.0 }),
      ],
    };
    const payload2Text = `cb(${JSON.stringify({
      FieldName: rainFields,
      Rows: [
        // Duplicate 57071 should be ignored
        makeZDZRow({ id: "57071", name: "孟津", lon: 112.44, lat: 34.82, county: "孟津区", val: 999 }),
        makeZDZRow({ id: "O4812", name: "付店", lon: 112.50, lat: 34.05, county: "汝阳县", val: 62.5 }),
      ],
    })})`;

    const { records, valueById } = parseStationRecords([payload1, payload2Text], "rainsum", { cityFilter: "洛阳市" });
    expect(records.length).toBe(4);
    expect(records[0].id).toBe("O4812");
    expect(records[0].township).toBe("付店镇");
    expect(records.find((r) => r.id === "57071").county).toBe("孟津区");
    expect(records.find((r) => r.id === "57071").val).toBe(12.6);
    expect(records.find((r) => r.id === "57076").county).toBe("偃师区");

    const snowFields = new Array(28).fill("");
    snowFields[25] = "SNOWDEPTH_CURRENT_VALUE";
    const snowMap = parseSnowDepthMap([{ FieldName: snowFields, Rows: [makeZDZRow({ id: "57071", name: "孟津", lon: 112.44, lat: 34.82, val: 4 })] }]);
    expect(snowMap.get("57071")).toBe(4);

    const report = buildLuoyangReport({
      records,
      valueById,
      statType: "rainsum",
      beginTime: "2026-08-06 08:00",
      endTime: "2026-08-07 08:00",
    });
    expect(report.title).toContain("累计雨量服务");
    expect(report.summary).toContain("国家观测站降雨量");
    expect(report.summary).toContain("偃师55.4");
    expect(report.summary).toContain("乡镇站雨量最大");
    expect(report.rainstormSummary).toContain("暴雨以上有2个站");
    expect(report.rainstormSummary).toContain("汝阳县付店镇付店62.5毫米");
    expect(report.countyStats["全市合计"].count).toBe(4);
    expect(report.countyStats["孟津"].count).toBe(1);

    // Wind level helper & ascending tempmin sorting
    expect(getWindLevel(17.5)).toBe(8);
    expect(getWindLevel(25.0)).toBe(10);

    const tempFields = new Array(28).fill("");
    tempFields[25] = "AIRTEMP_MIN_VALUE";
    const tempParsed = parseStationRecords([{
      FieldName: tempFields,
      Rows: [
        makeZDZRow({ id: "57077", name: "栾川", lon: 111.61, lat: 33.78, county: "栾川县", val: -8.5 }),
        makeZDZRow({ id: "57070", name: "新安", lon: 112.13, lat: 34.72, county: "新安县", val: -3.2 }),
      ],
    }], "tempmin", { cityFilter: "洛阳市" });
    expect(tempParsed.records[0].val).toBe(-8.5);
  });

  it("activates server/plugins/lyqx-rain-service and plots queried stations onto the map via proxy", async () => {
    const pluginDir = path.resolve(import.meta.dir, "../../../server/plugins/lyqx-rain-service");
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8"));
    const mod = await import(path.join(pluginDir, "index.js"));

    const windFields = new Array(28).fill("");
    windFields[25] = "WIND_EXMAX_SPEEDVALUE";
    windFields[26] = "WIND_EXMAX_DIRVALUE";
    windFields[27] = "WIND_EXMAX_HAPPENTIME";

    const proxiedTargets = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u === "/api/plugins") {
        return makeResponse({
          plugins: [{
            id: manifest.id,
            enabled: true,
            entryUrl: "/plugins/lyqx-rain-service/index.js?v=test",
            baseUrl: "/plugins/lyqx-rain-service",
            dataUrl: "/plugins/lyqx-rain-service/data",
            manifest,
          }],
        });
      }
      if (u.includes("/panel.html") || u.includes("/style.css")) {
        return makeResponse("");
      }
      if (u.startsWith("/api/plugins/lyqx-rain-service/proxy?url=")) {
        const target = decodeURIComponent(u.split("url=")[1]);
        proxiedTargets.push(target);
        if (target.includes("henan_county")) {
          return makeResponse({
            FieldName: windFields,
            Rows: [
              makeZDZRow({ id: "57077", name: "栾川", lon: 111.61, lat: 33.78, county: "栾川县", val: 21.4, dir: 315, occurTime: "2026-08-07 03:20" }),
              makeZDZRow({ id: "57070", name: "新安", lon: 112.13, lat: 34.72, county: "新安县", val: 16.2, dir: 290, occurTime: "2026-08-07 02:10" }),
            ],
          });
        }
        return makeResponse({ FieldName: windFields, Rows: [] });
      }
      return makeResponse({}, 404);
    };

    setPluginModuleImporter(async () => mod);

    await initPlugins({
      getActiveWindow: () => win,
      getWindowById: (id) => (id === win.id ? win : null),
      getMapInstance: (id) => (id === win.id ? map : null),
      headlessPanel: true,
    });

    const presets = getPluginPresets();
    expect(presets.map((p) => p.id)).toEqual([
      "plugin:lyqx-rain-service:rainsum",
      "plugin:lyqx-rain-service:windexmax",
      "plugin:lyqx-rain-service:tempmax",
      "plugin:lyqx-rain-service:tempmin",
    ]);

    await executePluginPreset("plugin:lyqx-rain-service:windexmax", { winId: win.id });
    expect(proxiedTargets.length).toBe(3); // henan_county, henan_gugan, henan_area
    expect(proxiedTargets[0]).toContain("172.18.152.105:10003");

    const wbLayer = getLayersForWindow(win).find((l) => l.id === "plugin-lyqx-rain-service-aws-windexmax");
    expect(wbLayer).toBeTruthy();
    expect(wbLayer.type).toBe("plugin-wind-barbs");
    const wbCtrl = getPluginWindBarbsController("plugin-lyqx-rain-service-aws-windexmax");
    expect(wbCtrl?.state?.points?.length).toBe(2);
    expect(buildLegendItems(win).length).toBe(1);
  });
});
