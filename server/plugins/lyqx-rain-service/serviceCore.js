// serviceCore.js - Pure ES module for Luoyang/Henan 一体化 1.0 (v2021) & 2.0 (v2025) AWS queries,
// station parsing, Luoyang county statistics, and meteorological service report generation.

export const DEFAULT_API_V2021 = "http://172.18.152.105:10003";
export const DEFAULT_API_V2025 = "http://172.18.152.108:10005";

export const STATION_COLLECTIONS = ["henan_county", "henan_gugan", "henan_area"];

export const TYPE_CONFIG = {
  rainsum: {
    val: "RAIN_SUM_VALUE",
    threshold: [250, 100, 50, 25, 10, 0.1, 0],
    name: "累计雨量",
    unit: "毫米",
    shortUnit: "mm",
    element: "RAIN12",
    colormap: "RAIN12",
    asc: false,
    v2021Query: "ZDZ.GetRainSumByCollectionCodeAndTimeRange|1|String;onehour",
    v2025Query: "complex/GetDataByCollectionCodeAndWeatherKeysAndTimeRanges_v3?dataRate=onehour&weatherKeys=rain_sum,qc_rain_sum",
  },
  rain1max: {
    occurTime: "RAIN_MAX_HAPPENTIME",
    val: "RAIN_MAX_VALUE",
    threshold: [250, 100, 50, 25, 10, 0.1, 0],
    name: "小时雨强",
    unit: "毫米",
    shortUnit: "mm/h",
    element: "RAIN12",
    colormap: "RAIN12",
    asc: false,
    v2021Query: "ZDZ.GetRainMaxByCollectionCodeAndTimeRange|1|String;onehour",
    v2025Query: "history/GetHisRankDataByCollectionCodesAndTimeRange_v3?dataRate=onehour&weatherKeys=rain_max&sortN=",
  },
  windexmax: {
    occurTime: "WIND_EXMAX_HAPPENTIME",
    direction: "WIND_EXMAX_DIRVALUE",
    val: "WIND_EXMAX_SPEEDVALUE",
    level: "WIND_EXMAX_POWERVALUE",
    threshold: [32.6, 28.5, 24.5, 20.8, 17.2, 13.9, 0],
    name: "极大风速",
    unit: "米/秒",
    shortUnit: "m/s",
    element: "WIND",
    colormap: "WIND",
    asc: false,
    v2021Query: "ZDZ.GetWindExMaxByCollectionCodeAndTimeRange|1|String;onehour",
    v2025Query: "complex/GetDataByCollectionCodeAndWeatherKeysAndTimeRanges_v3?dataRate=onehour&weatherKeys=wind_exmax",
  },
  windmax: {
    occurTime: "WIND_MAX_HAPPENTIME",
    direction: "WIND_MAX_DIRVALUE",
    val: "WIND_MAX_SPEEDVALUE",
    level: "WIND_MAX_POWERVALUE",
    threshold: [32.6, 28.5, 24.5, 20.8, 17.2, 13.9, 0],
    name: "最大风速",
    unit: "米/秒",
    shortUnit: "m/s",
    element: "WIND",
    colormap: "WIND",
    asc: false,
    v2021Query: "ZDZ.GetWindMaxByCollectionCodeAndTimeRange|1|String;onehour",
    v2025Query: "complex/GetDataByCollectionCodeAndWeatherKeysAndTimeRanges_v3?dataRate=onehour&weatherKeys=wind_max",
  },
  tempmax: {
    occurTime: "AIRTEMP_MAX_HAPPENTIME",
    val: "AIRTEMP_MAX_VALUE",
    threshold: [45, 44, 42, 40, 37, 35, 0],
    name: "最高气温",
    unit: "℃",
    shortUnit: "°C",
    element: "TMP",
    colormap: "TMP",
    asc: false,
    v2021Query: "ZDZ.GetAirtempMaxByCollectionCodeAndTimeRange|1|String;onehour",
    v2025Query: "complex/GetDataByCollectionCodeAndWeatherKeysAndTimeRanges_v3?dataRate=onehour&weatherKeys=airtemp_max",
  },
  tempmin: {
    occurTime: "AIRTEMP_MIN_HAPPENTIME",
    val: "AIRTEMP_MIN_VALUE",
    threshold: [0, -2, -5, -8, -10, -15, -100],
    name: "最低气温",
    unit: "℃",
    shortUnit: "°C",
    element: "TMP",
    colormap: "TMP",
    asc: true,
    v2021Query: "ZDZ.GetAirtempMinByCollectionCodeAndTimeRange|1|String;onehour",
    v2025Query: "complex/GetDataByCollectionCodeAndWeatherKeysAndTimeRanges_v3?dataRate=onehour&weatherKeys=airtemp_min,qc_airtemp_min",
  },
  vismin: {
    occurTime: "VISIBILITY_MIN_HAPPENTIME",
    val: "VISIBILITY_MIN_VALUE",
    threshold: [5000, 2000, 1000, 500, 200, 50, 0],
    name: "最小能见度",
    unit: "米",
    shortUnit: "m",
    element: "RH",
    colormap: "RH",
    asc: true,
    v2021Query: "ZDZ.GetVisibilityMinByCollectionCodeAndTimeRange|1|String;onehour",
    v2025Query: "complex/GetDataByCollectionCodeAndWeatherKeysAndTimeRanges_v3?dataRate=onehour&weatherKeys=vis_min,qc_vis_min",
  },
  snowsum: {
    val: "SNOW_SUM_VALUE",
    threshold: [50, 20, 10, 5, 2.5, 0.1, 0],
    name: "累计降雪量",
    unit: "厘米",
    shortUnit: "cm",
    element: "SNOW",
    colormap: "SNOW",
    asc: false,
    v2021Query: "ZDZ.GetSnowSumByCollectionCodeAndTimeRange|2|String;onehour",
    v2025Query: null, // snowsum uses v2021 endpoint even when v2025 is selected
  },
};

export const LUOYANG_NATIONAL_STATIONS = [
  ["O4854", "主城区"],
  ["57070", "新安"],
  ["57071", "孟津"],
  ["57076", "偃师"],
  ["57066", "洛宁"],
  ["57065", "宜阳"],
  ["57074", "伊川"],
  ["57077", "栾川"],
  ["57162", "嵩县"],
  ["57078", "汝阳"],
];

export const LUOYANG_COUNTIES = {
  全市合计: {},
  市区: { 洛龙区: 0, 老城区: 0, 涧西区: 0, 西工区: 0, 洛南新区: 0, 瀍河区: 0, 伊滨区: 0 },
  孟津: { 孟津区: 0, 吉利区: 0 },
  偃师: { 偃师区: 0 },
  伊川: { 伊川县: 0 },
  新安: { 新安县: 0 },
  洛宁: { 洛宁县: 0 },
  宜阳: { 宜阳县: 0 },
  栾川: { 栾川县: 0 },
  嵩县: { 嵩县: 0 },
  汝阳: { 汝阳县: 0 },
};

export const XIANGZHEN_MAP = {
  O2205: "小浪底镇", O4690: "白鹤镇", O4687: "小浪底镇", O4689: "会盟镇", O2676: "白鹤镇", O2678: "常袋镇",
  O2677: "横水镇", O4673: "朝阳镇", O4675: "白鹤镇", O4677: "常袋乡", O4679: "小浪底镇", O4680: "麻屯镇",
  O4681: "平乐镇", O4682: "会盟镇", O2206: "送庄镇", O2207: "会盟镇", O9007: "送庄镇", O9008: "麻屯镇",
  O4692: "送庄", O2208: "城关镇", O4693: "平乐镇", O4696: "麻屯镇", O4695: "朝阳镇", O4703: "小浪底镇",
  O4704: "会盟镇", O2221: "付店镇", O4809: "柏树乡", O4810: "城关镇", O4811: "大安乡", O4812: "付店镇",
  O4815: "上店镇", O4813: "靳村乡", O4817: "陶营乡", O4814: "三屯乡", O2680: "靳村乡", O2679: "付店镇",
  O4795: "三屯乡", O4796: "刘店镇", O4803: "王坪乡", O4804: "小店镇", O2220: "大安工业区", O2222: "蔡店乡",
  O4819: "柏树乡", O4820: "内埠镇", O4821: "付店镇", O4822: "刘店镇", O4816: "十八盘乡", O4818: "王坪乡",
  O4823: "小店镇", O4824: "陶营镇", O4825: "三屯镇", O4826: "十八盘乡", O4827: "王坪乡", O4828: "城关镇",
  O4829: "柏树乡", O4830: "上店镇", O4617: "德亭镇", O4618: "德亭镇", O2682: "田湖镇", O2681: "库区乡",
  O4602: "九店乡", O4596: "黄庄乡", O4604: "纸房乡", O4606: "旧县镇", O2198: "白河乡", O2199: "饭坡乡",
  O2197: "阎庄镇", O2196: "德亭镇", O2195: "车村镇", O2194: "木植街乡", O4625: "车村镇", O4626: "德亭镇",
  O4629: "旧县镇", O4620: "黄庄乡", O4609: "白河镇", O4610: "白河镇", O4611: "车村镇", O4622: "木植街乡",
  O4616: "大章镇", O4621: "九店乡", O4631: "城关镇", O4632: "大坪乡", O4633: "大章镇", O4652: "石井镇",
  O4663: "正村镇", O4655: "北冶镇", O4658: "磁涧镇", O4660: "石井镇", O4661: "石寺镇", O4651: "石寺镇",
  O2685: "磁涧镇", O2686: "石寺镇", O2687: "铁门镇", O2684: "仓头镇", O4640: "曹村镇", O4641: "正村乡",
  O4642: "五头镇", O2202: "南李村镇", O2201: "石井镇", O2200: "北冶镇", O9009: "铁门镇", O4666: "石井镇",
  O4649: "曹村乡", O4653: "五头镇", O4672: "仓头镇", O4686: "北冶镇", O4702: "正村镇", O4474: "上戈镇",
  O4475: "陈吴乡", O4476: "城郊乡", O4477: "底张乡", O4478: "河底镇", O4479: "罗岭乡", O4480: "上戈镇",
  O4481: "西山底乡", O4482: "小界乡", O4483: "赵村乡", O2675: "马店乡", O2674: "长水乡", O4463: "故县乡",
  O4464: "西山底乡", O4467: "涧口乡", O4468: "罗岭乡", O4471: "中河乡", O2184: "兴华镇", O2183: "河底镇",
  O2182: "马店乡", O2181: "上戈镇", O2180: "下峪镇", O2179: "小界乡", O4485: "底张乡", O4484: "神灵寨",
  O4489: "涧口乡", O4490: "景阳镇", O4491: "城郊乡", O4492: "城关镇", O4493: "回族镇", O4487: "东宋镇",
  O4486: "赵村镇", O4488: "故县镇", O4494: "小界镇", O4725: "山化乡", O2689: "缑氏镇", O2690: "邙岭镇",
  O2688: "府店乡", O2691: "大口乡", O4712: "首阳山镇", O4714: "翟镇", O4724: "山化镇", O4710: "岳滩镇",
  O2211: "顾县镇", O2210: "高龙镇", O4730: "府店镇", O4731: "府店镇", O2212: "大口镇", O2213: "岳滩镇",
  O4736: "缑氏镇", O4777: "白元乡", O4778: "葛寨乡", O4779: "酒后乡", O4780: "鸣皋镇", O4781: "鸣皋镇",
  O4776: "吕店乡", O4770: "白沙镇", O4773: "高山镇", O2692: "白元镇", O2694: "酒后乡", O2693: "高山镇",
  O2695: "吕店镇", O4769: "高山镇", O4753: "鸣皋乡", O4754: "葛寨乡", O4756: "白沙乡", O4758: "鸦岭乡",
  O4760: "水寨镇", O4763: "半坡乡", O4765: "彭婆镇", O4767: "平等乡", O2216: "江左镇", O2215: "水寨镇",
  O2217: "葛寨乡", O4790: "半坡镇", O4787: "城关镇", O4791: "鸣皋镇", O4789: "彭婆镇", O4788: "平等乡",
  O4786: "鸦岭镇", O4771: "白沙镇", O2191: "花果山乡", O4574: "樊村乡", O4575: "寻村镇", O4576: "赵堡乡",
  O4569: "樊村乡", O4570: "城关乡", O4573: "张坞乡", O2698: "莲庄乡", O2697: "樊村乡", O2696: "白杨镇",
  O2699: "盐镇", O4549: "柳泉镇", O4550: "王庄乡", O4563: "上观乡", O2193: "柳泉镇", O2192: "赵堡乡",
  O2190: "高村镇", O4578: "盐镇", O4581: "董王庄乡", O4567: "张午镇", O4568: "三乡镇", O4582: "韩城镇",
  O4583: "上观乡", O4584: "锦屏镇", O4585: "香鹿山镇", O4586: "张坞镇", O4531: "潭头镇", O4527: "栾川乡",
  O4530: "石庙镇", O4523: "城关镇", O4524: "赤土店镇", O4525: "合峪镇", O4526: "叫河镇", O4529: "狮子庙镇",
  O4522: "白土乡", O2670: "潭头镇", O4516: "狮子庙镇", O4517: "庙子乡", O4518: "石庙乡", O4519: "潭头镇",
  O4521: "城关镇", O4509: "冷水镇", O4510: "合峪镇", O4507: "赤土店镇", O2187: "秋扒乡", O2189: "合峪镇",
  O2186: "陶湾镇", O2185: "三川镇", O2188: "庙子乡", O2868: "叫河镇", O4532: "白土乡", O4533: "合浴镇",
  O4534: "叫河乡", O4535: "庙子镇", O4528: "秋扒乡", O4536: "白土镇", O4544: "城关镇", O4542: "赤土店镇",
  O4543: "冷水镇", O4545: "石庙镇", O4541: "叫河镇", O2224: "白马寺镇", O4844: "瀍河区", O4845: "瀍河区",
  O2683: "吉利区", O2228: "吉利区", O2223: "工农乡", O4850: "辛店镇", O4856: "涧西区", O4846: "老城区",
  O4847: "老城区", O2673: "龙门镇", O2672: "李楼镇", O2671: "丰李镇", O4841: "洛龙区", O4848: "洛龙区",
  O4849: "洛龙区", O4854: "洛龙区", O2225: "安乐镇", O2227: "西工区", O2226: "西工区", O4851: "西工区",
  O4709: "庞村镇", O4713: "佃庄镇", O4715: "李村镇", O4716: "诸葛镇", O4717: "寇店镇", O4842: "伊滨区",
  O4843: "伊滨区", O4852: "寇店镇", O4853: "诸葛镇", O4855: "寇店镇", O4858: "寇店镇",
};

const WIND_LEVELS = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7, 37.0, 41.5, 46.2, 51.0, 56.1, 61.3];

export function getWindLevel(v) {
  let level = 0;
  for (let i = 0; i < WIND_LEVELS.length; i++) {
    if (v >= WIND_LEVELS[i]) level = i + 1;
    else break;
  }
  return level;
}

export function round1(v) {
  if (!Number.isFinite(v)) return "0.0";
  return (Math.round(v * 10) / 10).toFixed(1);
}

export function normalizeCountyName(raw) {
  return String(raw || "")
    .replace("偃师市", "偃师区")
    .replace("孟津县", "孟津区")
    .trim();
}

export function formatDateTimeInput(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ensureSeconds(dtStr) {
  const s = String(dtStr || "").trim().replace("T", " ");
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(s)) return `${s}:00`;
  return s;
}

export function computeSnowDepthTime(endTimeStr, snowHourOption) {
  if (!snowHourOption || snowHourOption === "none") return null;
  const clean = ensureSeconds(endTimeStr);
  if (snowHourOption === "current") {
    return clean.slice(0, 16) + ":00";
  }
  const h = String(Number(snowHourOption)).padStart(2, "0");
  return `${clean.slice(0, 10)} ${h}:00:00`;
}

export function buildQueryURL({ apiVersion = "v2021", statType = "rainsum", collectionCode = "henan_county", beginTime, endTime, apiV2021Base = DEFAULT_API_V2021, apiV2025Base = DEFAULT_API_V2025, ts = Date.now() }) {
  const cfg = TYPE_CONFIG[statType] || TYPE_CONFIG.rainsum;
  const b = ensureSeconds(beginTime);
  const e = ensureSeconds(endTime);

  const useV2025 = apiVersion === "v2025" && Boolean(cfg.v2025Query);
  if (useV2025) {
    const base = String(apiV2025Base || DEFAULT_API_V2025).replace(/\/+$/, "");
    return `${base}/weather/zdz/zdz/${cfg.v2025Query}&collectionCode=${encodeURIComponent(collectionCode)}&beginTime=${encodeURIComponent(b)}&endTime=${encodeURIComponent(e)}&isNeedStationInfo=true&excludeStationCodes=&blackType=1&u=&p=&_=${ts}`;
  }
  const base = String(apiV2021Base || DEFAULT_API_V2021).replace(/\/+$/, "");
  const iquery = `${cfg.v2021Query}|String;${collectionCode}|DateTime;${b}|DateTime;${e}`;
  return `${base}/Weather/ZDZ?projectname=&calltype=5&iquery=${encodeURIComponent(iquery)}&_=${ts}`;
}

export function buildSnowDepthURL({ apiVersion = "v2021", snowTime, collectionCode = "henan_county", apiV2021Base = DEFAULT_API_V2021, apiV2025Base = DEFAULT_API_V2025, ts = Date.now() }) {
  if (apiVersion === "v2025") {
    const base = String(apiV2025Base || DEFAULT_API_V2025).replace(/\/+$/, "");
    return `${base}/weather/zdz/zdz/complex/GetDataByCollectionCodeAndWeatherKeys_v3?dataRate=onehour&weatherKeys=snowdepth_current&collectionCode=${encodeURIComponent(collectionCode)}&queryTime=${encodeURIComponent(snowTime)}&isNeedStationInfo=true&excludeStationCodes=&blackType=1&u=&p=&_=${ts}`;
  }
  const base = String(apiV2021Base || DEFAULT_API_V2021).replace(/\/+$/, "");
  const iquery = `ZDZ.GetSnowDepthCurrentByCollectionCodeAndQueryTime|1|String;onehour|String;${collectionCode}|DateTime;${snowTime}`;
  return `${base}/Weather/ZDZ?projectname=&calltype=5&iquery=${encodeURIComponent(iquery)}&_=${ts}`;
}

export function parseZDZPayload(rawTextOrObj) {
  if (rawTextOrObj && typeof rawTextOrObj === "object") return rawTextOrObj;
  const text = String(rawTextOrObj || "").trim();
  if (!text) return { FieldName: [], Rows: [] };
  if (text.startsWith("{") || text.startsWith("[")) {
    return JSON.parse(text);
  }
  // Support legacy JSONP wrapper e.g. cb({...})
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(text.slice(firstBrace, lastBrace + 1));
  }
  return { FieldName: [], Rows: [] };
}

/**
 * Merge ZDZ payloads across collections (henan_county, henan_gugan, henan_area) into
 * deduplicated structured station records with lon/lat/val metadata.
 */
export function parseStationRecords(payloads, statType, { cityFilter = "洛阳市" } = {}) {
  const cfg = TYPE_CONFIG[statType] || TYPE_CONFIG.rainsum;
  const seen = new Map();
  const records = [];

  for (const raw of payloads) {
    const data = parseZDZPayload(raw);
    const fields = Array.isArray(data?.FieldName) ? data.FieldName : [];
    const rows = Array.isArray(data?.Rows) ? data.Rows : [];
    const valPos = fields.indexOf(cfg.val);
    if (valPos === -1) continue;
    const dirPos = cfg.direction ? fields.indexOf(cfg.direction) : -1;
    const timePos = cfg.occurTime ? fields.indexOf(cfg.occurTime) : -1;

    for (const v of rows) {
      if (!Array.isArray(v) || v.length <= valPos) continue;
      const id = String(v[0] ?? "").trim();
      if (!id || seen.has(id)) continue;

      const rawVal = v[valPos];
      const numVal = rawVal === null || rawVal === undefined || rawVal === "" ? null : Number(rawVal);
      seen.set(id, numVal);

      const city = String(v[12] || "").trim();
      if (cityFilter && city !== cityFilter) continue;
      if (numVal === null || !Number.isFinite(numVal)) continue;

      const county = normalizeCountyName(v[13]);
      const stationName = String(v[1] || id).trim();
      const lon = Number(v[4]);
      const lat = Number(v[5]);
      const alt = v[8] !== null && v[8] !== undefined ? Number(v[8]) : null;
      const dir = dirPos >= 0 && v[dirPos] !== null && v[dirPos] !== undefined ? Number(v[dirPos]) : null;
      const occurTime = timePos >= 0 && v[timePos] ? String(v[timePos]) : null;

      records.push({
        id,
        name: stationName,
        fullName: `${county}${stationName}`,
        county,
        city,
        township: XIANGZHEN_MAP[id] || "",
        lon: Number.isFinite(lon) ? lon : null,
        lat: Number.isFinite(lat) ? lat : null,
        alt,
        val: numVal,
        dir: Number.isFinite(dir) ? dir : null,
        windLevel: (statType === "windexmax" || statType === "windmax") ? getWindLevel(numVal) : null,
        occurTime,
      });
    }
  }

  records.sort((a, b) => (cfg.asc ? a.val - b.val : b.val - a.val));
  return { records, valueById: seen };
}

export function parseSnowDepthMap(payloads) {
  const map = new Map();
  for (const raw of payloads) {
    const data = parseZDZPayload(raw);
    const fields = Array.isArray(data?.FieldName) ? data.FieldName : [];
    const rows = Array.isArray(data?.Rows) ? data.Rows : [];
    const valPos = fields.indexOf("SNOWDEPTH_CURRENT_VALUE");
    if (valPos === -1) continue;
    for (const v of rows) {
      if (!Array.isArray(v) || v.length <= valPos) continue;
      const id = String(v[0] ?? "").trim();
      if (!id || map.has(id)) continue;
      const num = v[valPos] === null || v[valPos] === undefined ? null : Number(v[valPos]);
      if (num !== null && Number.isFinite(num)) {
        map.set(id, num);
      }
    }
  }
  return map;
}

/**
 * Compute Luoyang county breakdown & official meteorological service summary text.
 */
export function buildLuoyangReport({ records, valueById, snowDepthMap = null, statType = "rainsum", beginTime = "", endTime = "" }) {
  const cfg = TYPE_CONFIG[statType] || TYPE_CONFIG.rainsum;
  const thresholds = cfg.threshold;
  const isRainType = statType === "rainsum" || statType === "rain1max" || statType === "snowsum";
  const isWind = statType === "windexmax" || statType === "windmax";
  const hasSnow = Boolean(snowDepthMap && snowDepthMap.size > 0);

  // County stats
  const countyStats = {};
  for (const key of Object.keys(LUOYANG_COUNTIES)) {
    countyStats[key] = {
      name: key,
      count: 0,
      sum: 0,
      avg: "0.0",
      levelCount: new Array(thresholds.length).fill(0),
      stations: [],
    };
  }

  for (const key of Object.keys(LUOYANG_COUNTIES)) {
    const matchMap = LUOYANG_COUNTIES[key];
    for (const rec of records) {
      if (!Object.prototype.hasOwnProperty.call(matchMap, rec.county)) continue;
      countyStats[key].count++;
      countyStats[key].sum += rec.val;
      countyStats[key].stations.push(rec);

      countyStats["全市合计"].count++;
      countyStats["全市合计"].sum += rec.val;
      countyStats["全市合计"].stations.push(rec);

      for (let i = 0; i < thresholds.length; i++) {
        if (rec.val >= thresholds[i]) {
          countyStats[key].levelCount[i]++;
          countyStats["全市合计"].levelCount[i]++;
          break;
        }
      }
    }
  }

  for (const key of Object.keys(countyStats)) {
    const st = countyStats[key];
    if (st.count > 0) {
      st.avg = round1(st.sum / st.count);
      st.stations.sort((a, b) => (cfg.asc ? a.val - b.val : b.val - a.val));
    }
  }

  // National stations
  const gjKeys = new Set();
  const nationalRows = LUOYANG_NATIONAL_STATIONS.map(([id, label]) => {
    gjKeys.add(id);
    const raw = valueById?.get(id);
    const val = raw !== undefined && raw !== null && Number.isFinite(raw) ? raw : 0;
    const valid = raw !== undefined && raw !== null && Number.isFinite(raw);
    const snow = hasSnow ? (snowDepthMap.get(id) ?? 0) : null;
    return { id, label, val, valid, snow };
  });

  let avgWhenSnow = null;
  if (hasSnow) {
    let cnt = 0;
    let total = 0;
    for (const s of nationalRows) {
      if (s.valid) { cnt++; total += s.val; }
    }
    avgWhenSnow = cnt > 0 ? round1(total / cnt) : "0.0";
    // 主城区 average of 孟津(2), 偃师(3), 宜阳(5), 伊川(6) matching v2025API.js
    nationalRows[0].val = Number(round1((nationalRows[2].val + nationalRows[3].val + nationalRows[5].val + nationalRows[6].val) / 4));
    nationalRows[0].snow = Number(round1((nationalRows[2].snow + nationalRows[3].snow + nationalRows[5].snow + nationalRows[6].snow) / 4));
  }

  nationalRows.sort((a, b) => (cfg.asc ? a.val - b.val : b.val - a.val));

  const formatShortTime = (s) => {
    const m = String(s || "").match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2})/);
    if (!m) return String(s || "");
    return `${m[3]}日${m[4]}时`;
  };
  const formatTitleTime = (s, withYear) => {
    const m = String(s || "").match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2})/);
    if (!m) return String(s || "");
    return withYear ? `${m[1]}年${m[2]}月${m[3]}日${m[4]}时` : `${m[2]}月${m[3]}日${m[4]}时`;
  };

  const title = `${cfg.name}服务（${formatTitleTime(beginTime, true)}-${formatTitleTime(endTime, false)}，单位：${cfg.unit}）`;
  const elemName = statType === "rainsum" ? "降雨量" : cfg.name;
  const xzElemName = statType === "rainsum" ? "雨量" : cfg.name;
  const extremeLabel = cfg.asc ? "最小" : "最大";

  const natStrs = [];
  for (const s of nationalRows) {
    if (statType === "tempmin" || statType === "vismin" || s.val > 0 || (hasSnow && s.snow > 0)) {
      let item = `${s.label}${s.val}${isWind ? `（${getWindLevel(s.val)}级）` : ""}`;
      if (hasSnow) item += `/${s.snow}`;
      natStrs.push(item);
    }
  }

  let summary = `${formatShortTime(beginTime)}至${formatShortTime(endTime)}`;
  if (isRainType) {
    summary += `全市平均降雨量（${cfg.unit}）为${hasSnow ? avgWhenSnow : countyStats["全市合计"].avg}，`;
  }
  if (natStrs.length === 0) {
    summary += isRainType ? "国家观测站无降水。" : "国家观测站暂无有效数据。";
  } else {
    summary += `国家观测站${elemName}（${cfg.unit}）为：${natStrs.join("、")}。`;
  }

  // Township extreme top 3 + threshold counts
  const xzThresholds = thresholds.slice(0, 5);
  const xzCounts = new Array(xzThresholds.length).fill(0);
  const topTownships = [];
  let xzTotal = 0;

  for (const rec of records) {
    if (gjKeys.has(rec.id)) continue;
    if (statType === "tempmin" || statType === "vismin" || rec.val > 0) {
      xzTotal++;
      if (topTownships.length < 3) {
        topTownships.push(`${rec.fullName}${rec.val}${isWind ? `（${getWindLevel(rec.val)}级）` : ""}`);
      }
    }
    for (let i = 0; i < xzThresholds.length; i++) {
      if (rec.val >= xzThresholds[i]) {
        xzCounts[i]++;
        break;
      }
    }
  }

  if (xzTotal > 0) {
    summary += `同时段乡镇站${xzElemName}${extremeLabel}（${cfg.unit}）为：${topTownships.join("、")}`;
    if (isRainType) {
      const aboveParts = [];
      for (let i = 0; i < xzThresholds.length; i++) {
        if (xzCounts[i] > 0) aboveParts.push(`${xzThresholds[i]}${cfg.unit}以上有${xzCounts[i]}个站`);
      }
      if (aboveParts.length > 0) summary += `，${aboveParts.join("，")}`;
    }
    summary += "。";
  } else if (isRainType) {
    summary += "同时段乡镇站无降水。";
  }

  // Rainstorm (>=50mm) breakdown
  let rainstormSummary = "";
  if (isRainType) {
    const heavy = [];
    for (const rec of records) {
      if (rec.val >= 50) {
        const label = gjKeys.has(rec.id)
          ? `${rec.name}观测站`
          : (rec.township ? `${rec.county}${rec.township}${rec.name}` : rec.fullName);
        heavy.push(`${label}${rec.val}${cfg.unit}`);
      }
    }
    rainstormSummary = heavy.length > 0
      ? `暴雨以上有${heavy.length}个站：${heavy.join("、")}。`
      : "无暴雨。";
  }

  return {
    title,
    summary,
    rainstormSummary,
    countyStats,
    thresholds,
  };
}
