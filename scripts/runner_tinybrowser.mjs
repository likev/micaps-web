#!/usr/bin/env bun
/**
 * runner_tinybrowser.mjs - Lightweight local E2E & visual smoke test using tinybrowser (CDP).
 * Uses ~30MB RAM (safe for small VPS/containers where headless Chromium would OOM).
 *
 * Usage:
 *   bun scripts/runner_tinybrowser.mjs [--url http://127.0.0.1:8088/] [--screenshot-dir ./tmp-shots]
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const args = process.argv.slice(2);
const argVal = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
};

const APP_URL = argVal("--url", process.env.APP_URL || "http://127.0.0.1:8088/");
const SHOT_DIR = argVal("--screenshot-dir", process.env.TINYBROWSER_SHOT_DIR || "");

function ensureDaemon() {
  const out = execSync("tinybrowser daemon start", { encoding: "utf-8" }).trim();
  const line = out.split("\n").reverse().find((l) => l.trim().startsWith("{"));
  const info = JSON.parse(line);
  if (!info?.url) throw new Error(`Unexpected tinybrowser daemon output: ${out}`);
  return info.url;
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => reject(e);
    });
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(`${m.error.code}: ${m.error.message}`));
        else resolve(m.result);
      } else if (m.method === "Runtime.exceptionThrown") {
        this.exceptions.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text);
      }
    };
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 20000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalJS(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r?.result?.value;
  }
  async clickAt(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  async screenshot(filename) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    if (r?.data) {
      const out = path.join(SHOT_DIR, filename);
      fs.writeFileSync(out, Buffer.from(r.data, "base64"));
      console.log(`  [shot] ${out}`);
    }
  }
  close() { this.ws.close(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
  console.log(`  ✓ ${msg}`);
};

const tbUrl = ensureDaemon();
const targets = await (await fetch(`${tbUrl}/json/list`)).json();
const page = targets.find((t) => t.type === "page") || targets[0];
const cdp = new CDP(page.webSocketDebuggerUrl);

try {
  await cdp.ready;
  for (const d of ["Runtime.enable", "Page.enable"]) {
    try { await cdp.send(d); } catch {}
  }
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  } catch {}

  console.log(`[tinybrowser] Testing ${APP_URL}`);
  await cdp.send("Page.navigate", { url: APP_URL });
  await sleep(3000);

  // 1. Core chrome & StatusBar placement
  const init = await cdp.evalJS(`(() => {
    const q = (s) => document.querySelector(s);
    const nb = q('#navbar');
    const nbStyle = nb ? getComputedStyle(nb) : null;
    const rightBtns = Array.from(q('.status-bar-right')?.querySelectorAll('button') || []).map(b => b.id);
    const layerName = q('.layer-name');
    return {
      title: document.title,
      navbarPos: nbStyle?.position,
      navbarBackdrop: nbStyle?.backdropFilter,
      rightBtns,
      loadMode: q('#btn-toggle-load-mode')?.getAttribute('data-load-mode'),
      presetOpts: document.querySelectorAll('#select-preset option').length,
      layerNameFits: layerName ? (layerName.scrollWidth <= layerName.clientWidth + 2) : true,
      layerNameText: layerName?.textContent?.trim(),
      rawBraces: (document.body?.innerText || '').match(/\\{(?:model-name|model|level)[^}]*\\}/g) || [],
    };
  })()`);

  assert(init.title.includes("MICAPS-Web"), `Document title loaded (${init.title})`);
  assert(init.navbarPos === "relative", `#navbar has position: relative (${init.navbarPos})`);
  assert(init.navbarBackdrop === "none", `#navbar has no nested backdrop-filter clipping (${init.navbarBackdrop})`);
  assert(
    init.rightBtns.indexOf("btn-toggle-load-mode") !== -1 &&
    init.rightBtns.indexOf("btn-toggle-load-mode") < init.rightBtns.indexOf("btn-toggle-layers"),
    `#btn-toggle-load-mode sits before #btn-toggle-layers in .status-bar-right (${init.rightBtns.join(", ")})`
  );
  assert(init.loadMode === "replace", `Load mode defaults to replace (${init.loadMode})`);
  assert(init.presetOpts > 50, `Config presets loaded (${init.presetOpts} options)`);
  assert(init.layerNameFits, `Default layer name fits cleanly without clipping ("${init.layerNameText}")`);
  assert(init.rawBraces.length === 0, `Zero unresolved title template braces in DOM`);
  await cdp.screenshot("01_initial_fixed.png");

  // 2. Replace <-> Overlay switch interaction
  const toggled = await cdp.evalJS(`(async () => {
    const btn = document.querySelector('#btn-toggle-load-mode');
    btn.click();
    await new Promise(r => setTimeout(r, 150));
    const on = btn.getAttribute('data-load-mode');
    btn.click();
    await new Promise(r => setTimeout(r, 150));
    const off = btn.getAttribute('data-load-mode');
    return { on, off };
  })()`);
  assert(toggled.on === "overlay" && toggled.off === "replace", `Replace/Overlay toggle round-trips cleanly`);

  // 3. Layout dropdown & flyout submenu visibility
  await cdp.evalJS(`document.querySelector('#btn-nav-layout').click()`);
  await sleep(200);
  const split2x2 = await cdp.evalJS(`(() => {
    const btn = Array.from(document.querySelectorAll('.layout-item-btn')).find(b => b.textContent.includes('2x2'));
    const r = btn?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  })()`);
  assert(Boolean(split2x2), `Layout menu opened with 2x2 Split item`);
  await cdp.clickAt(split2x2.x, split2x2.y);
  await sleep(200);
  const sub = await cdp.evalJS(`(() => {
    const menu = document.querySelector('.nav-layout-menu');
    const s = document.querySelector('.layout-submenu');
    return {
      menuBackdrop: menu ? getComputedStyle(menu).backdropFilter : null,
      subExists: !!s,
      subItems: Array.from(s?.querySelectorAll('button') || []).map(b => b.textContent.trim()),
    };
  })()`);
  assert(sub.menuBackdrop === "none", `.nav-layout-menu has no backdrop-filter clipping (${sub.menuBackdrop})`);
  assert(sub.subExists && sub.subItems.length === 5, `Layout flyout submenu rendered with all 5 contrast modes`);
  await cdp.screenshot("02_layout_submenu_fixed.png");

  // 4. Hamburger menu Language header & Brutalism theme polish
  await cdp.clickAt(10, 500);
  await sleep(150);
  await cdp.evalJS(`document.querySelector('#btn-nav-menu').click()`);
  await sleep(200);
  const menuHeaders = await cdp.evalJS(`Array.from(document.querySelectorAll('.nav-dropdown-menu .menu-section-header')).map(e => e.textContent.trim())`);
  assert(menuHeaders.length >= 3, `Hamburger menu section headers styled consistently (${menuHeaders.join(" | ")})`);
  await cdp.screenshot("03_nav_menu_fixed.png");

  // 5. Brutalism theme checks (toggle track off != yellow, no double border on history capsule)
  await cdp.clickAt(10, 500);
  await cdp.evalJS(`document.documentElement.setAttribute('data-theme', 'brutalism')`);
  await sleep(200);
  const brutal = await cdp.evalJS(`(() => {
    const loadSwitch = document.querySelector('#btn-toggle-load-mode .toggle-switch-ui');
    const histCap = document.querySelector('.nav-history-capsule');
    return {
      offBg: loadSwitch ? getComputedStyle(loadSwitch).backgroundColor : null,
      histCapBorderW: histCap ? getComputedStyle(histCap).borderTopWidth : null,
    };
  })()`);
  assert(brutal.offBg === "rgb(212, 208, 200)", `Brutalism OFF toggle track is neutral gray (${brutal.offBg})`);
  assert(brutal.histCapBorderW === "0px", `Brutalism history capsule has single clean border (${brutal.histCapBorderW})`);
  await cdp.screenshot("04_brutalism_fixed.png");

  assert(cdp.exceptions.length === 0, `Zero uncaught JS exceptions (${cdp.exceptions.length})`);
  console.log("\n[tinybrowser] All smoke checks passed!");
} finally {
  cdp.close();
}
