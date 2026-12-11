// Luoyang / Henan Rain, Wind, Temperature, Visibility & Snow Service Plugin for MICAPS-Web
// Integrates ~/lyqxweb/web/area/rain-service (一体化 1.0 v2021 & 2.0 v2025) into MICAPS-Web.

import {
  DEFAULT_API_V2021,
  DEFAULT_API_V2025,
  STATION_COLLECTIONS,
  TYPE_CONFIG,
  LUOYANG_COUNTIES,
  buildQueryURL,
  buildSnowDepthURL,
  computeSnowDepthTime,
  formatDateTimeInput,
  parseStationRecords,
  parseSnowDepthMap,
  buildLuoyangReport,
  round1,
} from "./serviceCore.js";

const LUOYANG_CENTER = [112.45, 34.62];

const LYQX_RAIN_STOPS = [
  { val: 0.1, color: [166, 242, 143, 255] },
  { val: 10, color: [61, 186, 61, 255] },
  { val: 25, color: [97, 184, 255, 255] },
  { val: 50, color: [0, 0, 225, 255] },
  { val: 100, color: [250, 0, 250, 255] },
  { val: 250, color: [128, 0, 64, 255] },
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dateToObsFilename(d) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}00.000`;
}

function parseObsFilenameToDate(file) {
  const m = String(file || "").match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0);
}

function parseDateTimeInput(str) {
  const m = String(str || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0);
}

function buildRollingObsFiles(endDate, count = 24, stepHours = 1) {
  const base = new Date(endDate.getTime());
  base.setMinutes(0, 0, 0);
  const files = [];
  for (let i = count - 1; i >= 0; i--) {
    files.push(dateToObsFilename(new Date(base.getTime() - i * stepHours * 3600 * 1000)));
  }
  return files;
}

function defaultTimeRange() {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 0, 0);
  if (now.getHours() < 8) {
    end.setDate(end.getDate() - 1);
  }
  const begin = new Date(end.getTime() - 24 * 3600 * 1000);
  return { begin: formatDateTimeInput(begin), end: formatDateTimeInput(end) };
}

export default {
  activate(ctx) {
    let shadowRoot = null;
    let lastReportText = "";
    let activeWinId = null;

    // Register CMA standard rainstorm palette into MICAPS-Web's shared COLORMAPS
    if (ctx.palettes?.register) {
      try {
        ctx.palettes.register("LYQX_RAIN", LYQX_RAIN_STOPS);
      } catch {}
    }

    const state = {
      apiVersion: ctx.storage.get("apiVersion", "v2021"),
      statType: "rainsum",
      cityFilter: "洛阳市",
      snowOption: "none",
      interpolate: false,
      nonZeroOnly: false,
      rollingHours: null,
      ...defaultTimeRange(),
    };

    const getApiBases = () => ({
      apiV2021Base: ctx.settings.get("apiV2021Base") || DEFAULT_API_V2021,
      apiV2025Base: ctx.settings.get("apiV2025Base") || DEFAULT_API_V2025,
    });

    async function fetchAndRender({ statType = state.statType, winId = null, silent = false } = {}) {
      state.statType = statType;
      if (winId) activeWinId = winId;
      const cfg = TYPE_CONFIG[statType] || TYPE_CONFIG.rainsum;
      const statusEl = shadowRoot?.getElementById("lyqx-status");
      const btnQuery = shadowRoot?.getElementById("lyqx-query");
      if (statusEl && !silent) statusEl.textContent = `正在查询 ${cfg.name} (${state.apiVersion})...`;
      if (btnQuery && !silent) btnQuery.disabled = true;

      try {
        const { apiV2021Base, apiV2025Base } = getApiBases();
        const payloads = [];
        for (const col of STATION_COLLECTIONS) {
          const url = buildQueryURL({
            apiVersion: state.apiVersion,
            statType,
            collectionCode: col,
            beginTime: state.begin,
            endTime: state.end,
            apiV2021Base,
            apiV2025Base,
          });
          const resp = await ctx.http.proxy(url, { headers: { Accept: "application/json, text/plain, */*" } });
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => resp.statusText);
            throw new Error(`${col} HTTP ${resp.status}: ${errTxt.slice(0, 120)}`);
          }
          payloads.push(await resp.text());
        }

        let snowDepthMap = null;
        const snowTime = computeSnowDepthTime(state.end, state.snowOption);
        if (snowTime) {
          const snowUrl = buildSnowDepthURL({
            apiVersion: state.apiVersion,
            snowTime,
            collectionCode: "henan_county",
            apiV2021Base,
            apiV2025Base,
          });
          const sResp = await ctx.http.proxy(snowUrl);
          if (sResp.ok) {
            snowDepthMap = parseSnowDepthMap([await sResp.text()]);
          }
        }

        const { records, valueById } = parseStationRecords(payloads, statType, {
          cityFilter: state.cityFilter || "",
        });

        // Plot stations on MICAPS-Web map
        const mapPoints = records
          .filter((r) => r.lon !== null && r.lat !== null)
          .filter((r) => !state.nonZeroOnly || cfg.asc || r.val > 0)
          .map((r) => ({
            ...r,
            label: `${r.val}`,
          }));

        const isWindType = statType === "windexmax" || statType === "windmax";
        const effectiveColormap = statType === "rainsum" ? "LYQX_RAIN" : cfg.colormap;
        const onStationClick = (feat) => {
          const p = feat?.properties || {};
          const windInfo = p.windLevel ? ` (${p.windLevel}级${p.dir !== null && p.dir !== undefined ? `, ${p.dir}°` : ""})` : "";
          const timeInfo = p.occurTime ? ` @ ${p.occurTime}` : "";
          const town = p.township ? ` ${p.township}` : "";
          ctx.ui.toast("info", `${p.county || ""}${town} ${p.name || p.id}: ${p.val} ${cfg.unit}${windInfo}${timeInfo}`);
        };

        ctx.layers.clearAll(winId);
        if (mapPoints.length > 0) {
          if (isWindType && typeof ctx.layers.addWindBarbs === "function") {
            ctx.layers.addWindBarbs({
              id: `aws-${statType}`,
              name: `${state.cityFilter || "河南省"} ${cfg.name}`,
              element: "WIND",
              colormap: "WIND",
              unit: cfg.shortUnit,
              points: mapPoints.map((r) => ({
                ...r,
                speed: r.val,
                dir: r.dir ?? 0,
                label: `${round1(r.val)}`,
              })),
              showLabels: true,
              colorBySpeed: true,
              winId,
              onFeatureClick: onStationClick,
            });
          } else {
            ctx.layers.addPoints({
              id: `aws-${statType}`,
              name: `${state.cityFilter || "河南省"} ${cfg.name}`,
              element: cfg.element,
              colormap: effectiveColormap,
              unit: cfg.shortUnit,
              points: mapPoints,
              radius: 6,
              winId,
              onFeatureClick: onStationClick,
            });
          }

          if (state.interpolate && mapPoints.length >= 3) {
            const gridData = ctx.layers.interpolatePointsToGrid(mapPoints, {
              nLon: 36,
              nLat: 30,
              padding: 0.25,
            });
            ctx.layers.addGrid({
              id: `aws-${statType}-idw`,
              name: `${state.cityFilter || "河南省"} ${cfg.name} (IDW)`,
              element: cfg.element,
              colormap: effectiveColormap,
              gridData,
              render: { showFill: true, showLine: true, showLabels: true, opacity: 0.55 },
              winId,
            });
          }
        }

        // Render panel report & tables
        const report = buildLuoyangReport({
          records,
          valueById,
          snowDepthMap,
          statType,
          beginTime: state.begin,
          endTime: state.end,
        });
        lastReportText = [report.title, report.summary, report.rainstormSummary].filter(Boolean).join("\n");
        renderPanelResults(report, records, cfg);

        if (statusEl) {
          statusEl.textContent = `完成：共 ${records.length} 个有效站（地图显示 ${mapPoints.length} 站）`;
        }
        return { records, report };
      } catch (err) {
        if (statusEl) statusEl.textContent = `查询失败: ${err.message}`;
        if (!silent) ctx.ui.toast("error", `区域站查询失败: ${err.message}`);
        throw err;
      } finally {
        if (btnQuery) btnQuery.disabled = false;
      }
    }

    function renderPanelResults(report, records, cfg) {
      if (!shadowRoot) return;
      const titleEl = shadowRoot.getElementById("lyqx-report-title");
      const bodyEl = shadowRoot.getElementById("lyqx-report-body");
      const stormEl = shadowRoot.getElementById("lyqx-rainstorm-body");
      const countyEl = shadowRoot.getElementById("lyqx-county-table");
      const stnEl = shadowRoot.getElementById("lyqx-station-list");

      if (titleEl) titleEl.textContent = report.title;
      if (bodyEl) bodyEl.textContent = report.summary;
      if (stormEl) stormEl.textContent = report.rainstormSummary || "";

      if (countyEl) {
        const ths = report.thresholds;
        let head = "<thead><tr><th>区域</th><th>站数</th><th>均值</th>";
        for (let i = ths.length - 2; i >= 0; i--) {
          head += `<th>≥${ths[i]}</th>`;
        }
        head += "</tr></thead>";
        const rows = [];
        for (const key of Object.keys(LUOYANG_COUNTIES)) {
          const st = report.countyStats[key];
          if (!st || st.count === 0) continue;
          let tr = `<tr><td>${key}</td><td>${st.count}</td><td>${st.avg}</td>`;
          // Cumulative count >= threshold[i]
          for (let i = ths.length - 2; i >= 0; i--) {
            let cum = 0;
            for (let k = 0; k <= i; k++) cum += st.levelCount[k];
            tr += `<td>${cum}</td>`;
          }
          tr += "</tr>";
          rows.push(tr);
        }
        countyEl.innerHTML = rows.length > 0
          ? `<table class="lyqx-table">${head}<tbody>${rows.join("")}</tbody></table>`
          : "当前范围无县区统计（请切换到“洛阳市”查看县区统计）。";
      }

      if (stnEl) {
        if (records.length === 0) {
          stnEl.textContent = "暂无有效站点数据。";
        } else {
          stnEl.innerHTML = records.slice(0, 60).map((r, i) => {
            const windBadge = r.windLevel ? ` (${r.windLevel}级)` : "";
            const town = r.township ? ` · ${r.township}` : "";
            return `<div class="lyqx-stn-row" data-lon="${r.lon ?? ""}" data-lat="${r.lat ?? ""}">
              <span class="lyqx-stn-rank">#${i + 1}</span>
              <span class="lyqx-stn-name" title="${r.fullName}${town}">${r.county} ${r.name}${town}</span>
              <span class="lyqx-stn-val">${round1(r.val)} ${cfg.shortUnit}${windBadge}</span>
            </div>`;
          }).join("");

          stnEl.querySelectorAll(".lyqx-stn-row").forEach((row) => {
            row.addEventListener("click", () => {
              const lon = Number(row.getAttribute("data-lon"));
              const lat = Number(row.getAttribute("data-lat"));
              if (Number.isFinite(lon) && Number.isFinite(lat)) {
                ctx.map.flyTo({ center: [lon, lat], zoom: 11 });
              }
            });
          });
        }
      }
    }

    async function ensurePanelOpen(initialStatType = null) {
      if (initialStatType && TYPE_CONFIG[initialStatType]) {
        state.statType = initialStatType;
      }
      const panel = await ctx.ui.mountPanel();
      shadowRoot = panel?.root || null;
      if (!shadowRoot) return;

      const apiEl = shadowRoot.getElementById("lyqx-api");
      const typeEl = shadowRoot.getElementById("lyqx-type");
      const scopeEl = shadowRoot.getElementById("lyqx-scope");
      const snowEl = shadowRoot.getElementById("lyqx-snow");
      const beginEl = shadowRoot.getElementById("lyqx-begin");
      const endEl = shadowRoot.getElementById("lyqx-end");
      const idwEl = shadowRoot.getElementById("lyqx-idw");
      const nonZeroEl = shadowRoot.getElementById("lyqx-nonzero");

      if (apiEl) apiEl.value = state.apiVersion;
      if (typeEl) typeEl.value = state.statType;
      if (scopeEl) scopeEl.value = state.cityFilter;
      if (snowEl) snowEl.value = state.snowOption;
      if (beginEl) beginEl.value = state.begin;
      if (endEl) endEl.value = state.end;
      if (idwEl) idwEl.checked = state.interpolate;
      if (nonZeroEl) nonZeroEl.checked = state.nonZeroOnly;

      apiEl?.addEventListener("change", () => {
        state.apiVersion = apiEl.value;
        ctx.storage.set("apiVersion", state.apiVersion);
      });
      typeEl?.addEventListener("change", () => { state.statType = typeEl.value; });
      scopeEl?.addEventListener("change", () => { state.cityFilter = scopeEl.value; });
      snowEl?.addEventListener("change", () => { state.snowOption = snowEl.value; });
      beginEl?.addEventListener("change", () => {
        state.begin = beginEl.value.trim();
        state.rollingHours = null;
      });
      endEl?.addEventListener("change", () => {
        state.end = endEl.value.trim();
        state.rollingHours = null;
      });
      idwEl?.addEventListener("change", () => { state.interpolate = Boolean(idwEl.checked); });
      nonZeroEl?.addEventListener("change", () => { state.nonZeroOnly = Boolean(nonZeroEl.checked); });

      shadowRoot.querySelectorAll(".lyqx-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = btn.getAttribute("data-hours");
          if (val === "08-08") {
            const def = defaultTimeRange();
            state.begin = def.begin;
            state.end = def.end;
            state.rollingHours = null;
          } else {
            const hrs = Number(val) || 3;
            const now = new Date();
            now.setSeconds(0, 0);
            const from = new Date(now.getTime() - hrs * 3600 * 1000);
            state.begin = formatDateTimeInput(from);
            state.end = formatDateTimeInput(now);
            state.rollingHours = hrs;
          }
          if (beginEl) beginEl.value = state.begin;
          if (endEl) endEl.value = state.end;
        });
      });

      shadowRoot.querySelectorAll(".lyqx-tab").forEach((tab) => {
        tab.addEventListener("click", () => {
          const target = tab.getAttribute("data-tab");
          shadowRoot.querySelectorAll(".lyqx-tab").forEach((t) => t.classList.toggle("active", t === tab));
          shadowRoot.querySelectorAll(".lyqx-tab-pane").forEach((p) =>
            p.classList.toggle("active", p.getAttribute("data-pane") === target)
          );
        });
      });

      shadowRoot.getElementById("lyqx-query")?.addEventListener("click", () => {
        state.begin = beginEl?.value?.trim() || state.begin;
        state.end = endEl?.value?.trim() || state.end;
        fetchAndRender().catch(() => {});
      });

      shadowRoot.getElementById("lyqx-fly")?.addEventListener("click", () => {
        ctx.map.flyTo({ center: LUOYANG_CENTER, zoom: 8.5 });
      });

      shadowRoot.getElementById("lyqx-clear")?.addEventListener("click", () => {
        ctx.layers.clearAll();
        const statusEl = shadowRoot?.getElementById("lyqx-status");
        if (statusEl) statusEl.textContent = "已清除区域站图层。";
      });

      shadowRoot.getElementById("lyqx-copy")?.addEventListener("click", async () => {
        if (!lastReportText) return;
        try {
          await navigator.clipboard?.writeText(lastReportText);
          ctx.ui.toast("success", "服务简报已复制到剪贴板");
        } catch {
          ctx.ui.toast("warning", "请手动选中简报文本复制");
        }
      });
    }

    // Subscribe to the workstation's 1-minute silent Auto-Refresh cycle for rolling windows
    if (ctx.autoRefresh?.onTick) {
      ctx.autoRefresh.onTick(async () => {
        if (!state.rollingHours || ctx.layers.list(activeWinId).length === 0) return;
        const now = new Date();
        now.setSeconds(0, 0);
        const from = new Date(now.getTime() - state.rollingHours * 3600 * 1000);
        state.begin = formatDateTimeInput(from);
        state.end = formatDateTimeInput(now);
        const beginEl = shadowRoot?.getElementById("lyqx-begin");
        const endEl = shadowRoot?.getElementById("lyqx-end");
        if (beginEl) beginEl.value = state.begin;
        if (endEl) endEl.value = state.end;
        await fetchAndRender({ statType: state.statType, winId: activeWinId, silent: true }).catch(() => {});
      });
    }

    // Register quick-access presets under Preset Menu -> Plugins
    const quickPresets = [
      { id: "rainsum", name: "Luoyang AWS — Rainfall", name_zh: "洛阳区域站 — 累计雨量" },
      { id: "windexmax", name: "Luoyang AWS — Gust Wind", name_zh: "洛阳区域站 — 极大风速 (风羽)" },
      { id: "tempmax", name: "Luoyang AWS — Max Temp", name_zh: "洛阳区域站 — 最高气温" },
      { id: "tempmin", name: "Luoyang AWS — Min Temp", name_zh: "洛阳区域站 — 最低气温" },
    ];

    for (const qp of quickPresets) {
      ctx.presets.register({
        id: qp.id,
        name: qp.name,
        name_zh: qp.name_zh,
        category: "Plugins",
        hasLevel: false,
        isObservation: true,
        autoRefresh: true,
        async onLoad({ winId, isTimeStep, obsTime, silent }) {
          if (isTimeStep && obsTime) {
            const targetEnd = parseObsFilenameToDate(obsTime);
            const curBegin = parseDateTimeInput(state.begin);
            const curEnd = parseDateTimeInput(state.end);
            const spanMs = (curBegin && curEnd && curEnd > curBegin)
              ? (curEnd.getTime() - curBegin.getTime())
              : (24 * 3600 * 1000);
            if (targetEnd) {
              state.end = formatDateTimeInput(targetEnd);
              state.begin = formatDateTimeInput(new Date(targetEnd.getTime() - spanMs));
              const beginEl = shadowRoot?.getElementById("lyqx-begin");
              const endEl = shadowRoot?.getElementById("lyqx-end");
              if (beginEl) beginEl.value = state.begin;
              if (endEl) endEl.value = state.end;
            }
          } else {
            await ensurePanelOpen(qp.id);
            const endDt = parseDateTimeInput(state.end) || new Date();
            const files = buildRollingObsFiles(endDt, 24, 1);
            ctx.timeline?.setObservationTimeline?.({
              files,
              currentFile: files[files.length - 1],
              stepLength: 1,
              title: qp.name_zh,
              winId,
            });
          }
          await fetchAndRender({ statType: qp.id, winId, silent });
        },
        async onAutoRefresh({ winId }) {
          if (!state.rollingHours) return;
          const now = new Date();
          now.setSeconds(0, 0);
          const from = new Date(now.getTime() - state.rollingHours * 3600 * 1000);
          state.begin = formatDateTimeInput(from);
          state.end = formatDateTimeInput(now);
          await fetchAndRender({ statType: qp.id, winId, silent: true });
        },
      });
    }

    this._openPanel = () => ensurePanelOpen();
  },

  async openPanel() {
    if (typeof this._openPanel === "function") {
      await this._openPanel();
    }
  },

  deactivate() {
    this._openPanel = null;
  },
};
