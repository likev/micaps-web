// Local Points (lon/lat/val) & 2D Grid Template Plugin for MICAPS-Web

export default {
  activate(ctx) {
    let panelApi = null;

    async function renderPointsPayload(points, opts = {}) {
      const list = Array.isArray(points) ? points : (Array.isArray(points?.points) ? points.points : []);
      if (list.length === 0) {
        ctx.ui.toast("warning", "Point list is empty");
        return 0;
      }

      ctx.layers.addPoints({
        id: "points",
        name: opts.name || "Local Points (lon/lat/val)",
        element: opts.element || "TMP",
        colormap: opts.colormap || "TMP",
        unit: opts.unit ?? "°C",
        points: list,
        winId: opts.winId,
        onFeatureClick: (feat) => {
          const p = feat?.properties || {};
          ctx.ui.toast("info", `${p.name || "Point"}: ${p.val}${opts.unit ?? "°C"} (${Number(p.lat).toFixed(2)}°N, ${Number(p.lon).toFixed(2)}°E)`);
        },
      });

      if (opts.interpolate && list.length >= 3) {
        const gridData = ctx.layers.interpolatePointsToGrid(list, { nLon: 32, nLat: 28, padding: 1.5 });
        ctx.layers.addGrid({
          id: "points-idw",
          name: `${opts.name || "Local Points"} (IDW)`,
          element: opts.element || "TMP",
          colormap: opts.colormap || "TMP",
          gridData,
          render: { showFill: true, showLine: true, showLabels: true, opacity: 0.55 },
          winId: opts.winId,
        });
      }
      return list.length;
    }

    async function renderGridPayload(payload, opts = {}) {
      ctx.layers.addGrid({
        id: "grid",
        name: payload?.name || opts.name || "Local 2D Grid",
        element: payload?.element || opts.element || "TMP",
        colormap: payload?.colormap || payload?.element || opts.colormap || "TMP",
        gridData: payload,
        render: { showFill: true, showLine: true, showLabels: true, opacity: 0.72 },
        winId: opts.winId,
      });
    }

    // Register datasets in the Preset Menu -> Plugins section
    ctx.presets.register({
      id: "sample-points",
      name: "Local Points (lon/lat/val)",
      name_zh: "本地散点列表 (经纬度/数值)",
      category: "Plugins",
      hasLevel: false,
      isObservation: true,
      async onLoad({ winId }) {
        const data = await ctx.http.localJson("sample_points.json");
        await renderPointsPayload(data, { name: "Local Points (TMP)", element: "TMP", colormap: "TMP", unit: "°C", winId });
      },
    });

    ctx.presets.register({
      id: "sample-grid",
      name: "Local 2D Grid (Contours + Fill)",
      name_zh: "本地二维格点场 (等值线+填色)",
      category: "Plugins",
      hasLevel: false,
      isObservation: false,
      async onLoad({ winId }) {
        const grid = await ctx.http.localJson("sample_grid.json");
        await renderGridPayload(grid, { name: "Local 2D Grid (TMP)", winId });
      },
    });

    ctx.presets.register({
      id: "sample-wind-barbs",
      name: "Local Wind Barbs (CMA Metric)",
      name_zh: "本地风羽站点 (风向杆)",
      category: "Plugins",
      hasLevel: false,
      isObservation: true,
      async onLoad({ winId }) {
        const data = await ctx.http.localJson("sample_wind.json");
        const list = Array.isArray(data?.points) ? data.points : [];
        ctx.layers.addWindBarbs({
          id: "wind-barbs",
          name: data?.name || "Local Wind Barbs",
          element: "WIND",
          colormap: "WIND",
          unit: "m/s",
          points: list,
          showLabels: true,
          colorBySpeed: true,
          winId,
          onFeatureClick: (feat) => {
            const p = feat?.properties || {};
            ctx.ui.toast("info", `${p.name || "Station"}: ${p.speed} m/s (${p.dir}°)`);
          },
        });
      },
    });

    // Helper exposed so Plugin Manager -> "Open Panel" wires up panel events
    this._bindPanel = async () => {
      panelApi = await ctx.ui.mountPanel();
      const root = panelApi?.root;
      if (!root) return;

      const statusEl = root.getElementById("lpg-status");
      const tableEl = root.getElementById("lpg-table");
      const chkIdw = root.getElementById("chk-idw");
      const inpUrl = root.getElementById("inp-url");

      const renderTable = (points) => {
        if (!tableEl) return;
        const list = Array.isArray(points) ? points : [];
        tableEl.innerHTML = list
          .slice(0, 30)
          .map((p) => `<div class="lpg-row"><span>${p.name || "Station"}</span><span>${Number(p.lat).toFixed(2)}N, ${Number(p.lon).toFixed(2)}E</span><strong>${p.val}</strong></div>`)
          .join("");
      };

      root.getElementById("btn-load-points")?.addEventListener("click", async () => {
        try {
          statusEl.textContent = "Loading data/sample_points.json...";
          const data = await ctx.http.localJson("sample_points.json");
          const count = await renderPointsPayload(data, { interpolate: Boolean(chkIdw?.checked) });
          renderTable(data.points || data);
          statusEl.textContent = `Rendered ${count} lon/lat/val points.`;
        } catch (err) {
          statusEl.textContent = `Error: ${err.message}`;
          ctx.ui.toast("error", err.message);
        }
      });

      root.getElementById("btn-load-grid")?.addEventListener("click", async () => {
        try {
          statusEl.textContent = "Loading data/sample_grid.json...";
          const grid = await ctx.http.localJson("sample_grid.json");
          await renderGridPayload(grid);
          if (tableEl) tableEl.innerHTML = "";
          statusEl.textContent = `Rendered ${grid.lons?.length || grid.header?.n_lon}x${grid.lats?.length || grid.header?.n_lat} grid.`;
        } catch (err) {
          statusEl.textContent = `Error: ${err.message}`;
          ctx.ui.toast("error", err.message);
        }
      });

      root.getElementById("btn-fetch-url")?.addEventListener("click", async () => {
        const url = String(inpUrl?.value || "").trim();
        if (!url) return;
        try {
          statusEl.textContent = `Proxying ${url}...`;
          const payload = await ctx.http.proxyJson(url);
          if (Array.isArray(payload) || Array.isArray(payload?.points)) {
            const count = await renderPointsPayload(payload, { name: "Remote Points", interpolate: Boolean(chkIdw?.checked) });
            renderTable(payload.points || payload);
            statusEl.textContent = `Rendered ${count} remote points.`;
          } else {
            await renderGridPayload(payload, { name: "Remote 2D Grid" });
            if (tableEl) tableEl.innerHTML = "";
            statusEl.textContent = "Rendered remote 2D grid.";
          }
        } catch (err) {
          statusEl.textContent = `Proxy error: ${err.message}`;
          ctx.ui.toast("error", err.message);
        }
      });

      root.getElementById("btn-clear")?.addEventListener("click", () => {
        ctx.layers.clearAll();
        if (tableEl) tableEl.innerHTML = "";
        statusEl.textContent = "Cleared plugin layers.";
      });
    };
  },

  async openPanel() {
    if (typeof this._bindPanel === "function") {
      await this._bindPanel();
    }
  },

  deactivate() {
    this._bindPanel = null;
  },
};
