// title_template.test.js
// Verifies `{model-name: ...}` and `{level: ...}` menu title config templates,
// auto-recognition of default model/level, clean window title resolution without
// duplicate/conflicting model names (e.g. `BEIJING_MR Rain12` instead of `ECMWF Rain12 (BEIJING_MR)`),
// and config.json template integrity in both EN and ZH locales.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  hasModelTemplate,
  hasLevelTemplate,
  hasTitleTemplates,
  parseTitleTemplates,
  formatLevelToken,
  resolveTitleTemplate,
} from "../src/utils/titleTemplate.js";
import { localizeEntityName, setGlobalLocale } from "../src/lib/stores/i18nCore.js";
import { computeFullWindowTitle } from "../src/ui/tabs/windowTitles.js";
import {
  applyPresetToWindow,
  applyOverlayPresetToWindow,
  createDatasetGroupDescriptor,
  getFocusedDatasetGroup,
} from "../src/lib/services/appWorkflow.js";
import {
  createDefaultTab,
  createDefaultWindow,
  applyAutoAllocation,
  getVisibleWindows,
} from "../src/lib/stores/tabsCore.js";

const CONFIG_PATH = path.resolve(import.meta.dir, "../config.json");

describe("Menu Title Template Config Format ({model-name}, {level})", () => {
  beforeEach(() => {
    setGlobalLocale("en");
  });

  afterEach(() => {
    setGlobalLocale("en");
  });

  describe("1. Template Parsing & Auto-Recognition", () => {
    it("recognizes {model-name: ...}, {model: ...}, and {level: ...} tokens with defaults and units", () => {
      expect(hasModelTemplate("{model-name: ECMWF_HR} Rain12")).toBe(true);
      expect(hasModelTemplate("{model: GRAPES_GFS} CAPE")).toBe(true);
      expect(hasLevelTemplate("{level: 500 hPa} Upper-Air Sounding")).toBe(true);
      expect(hasTitleTemplates("Plain Surface Title")).toBe(false);

      const p1 = parseTitleTemplates("{model-name: ECMWF_HR} Rain12");
      expect(p1.hasModel).toBe(true);
      expect(p1.defaultModel).toBe("ECMWF_HR");
      expect(p1.hasLevel).toBe(false);

      const p2 = parseTitleTemplates("{model-name: ECMWF_HR} {level: 850hPa} 24h Temp Variation");
      expect(p2.hasModel).toBe(true);
      expect(p2.defaultModel).toBe("ECMWF_HR");
      expect(p2.hasLevel).toBe(true);
      expect(p2.defaultLevel).toBe(850);
      expect(p2.levelUnit).toBe("hPa");
      expect(p2.levelCompact).toBe(true);

      const p3 = parseTitleTemplates("FY-4B CHINA ({level: Ch12})");
      expect(p3.hasLevel).toBe(true);
      expect(p3.defaultLevel).toBe(12);
      expect(p3.levelUnit).toBe("Ch");

      const p4 = parseTitleTemplates("TDMOSAIC 3D ({level: 500 m})");
      expect(p4.hasLevel).toBe(true);
      expect(p4.defaultLevel).toBe(500);
      expect(p4.levelUnit).toBe("m");
    });

    it("createDatasetGroupDescriptor auto-recognizes default model and level from title templates", () => {
      const desc = createDatasetGroupDescriptor({
        id: "custom-template-preset",
        name: "{model-name: GRAPES_GFS} {level: 700hPa} Moisture Flux",
        layers: [],
      });
      expect(desc.model).toBe("GRAPES_GFS");
      expect(desc.hasLevel).toBe(true);
      expect(desc.defaultLevel).toBe(700);
      expect(desc.level).toBe(700);
    });
  });

  describe("2. Template Resolution & Formatting", () => {
    it("resolves defaults in menu context and substitutes live model/level overrides cleanly", () => {
      const tpl = "{model-name: ECMWF_HR} Rain12";
      expect(resolveTitleTemplate(tpl)).toBe("ECMWF_HR Rain12");
      expect(resolveTitleTemplate(tpl, { model: "BEIJING_MR" })).toBe("BEIJING_MR Rain12");
      // Observation sentinels must not replace an NWP model token
      expect(resolveTitleTemplate(tpl, { model: "SURFACE" })).toBe("ECMWF_HR Rain12");

      expect(formatLevelToken(700, { defaultText: "500hPa" })).toBe("700hPa");
      expect(formatLevelToken(700, { defaultText: "500 hPa" })).toBe("700 hPa");
      expect(formatLevelToken(13, { defaultText: "Ch12" })).toBe("Ch13");
      expect(formatLevelToken(3, { defaultText: "Ch12" })).toBe("Ch03");
      expect(formatLevelToken(3000, { defaultText: "500 m" })).toBe("3 km");
      expect(formatLevelToken(1500, { defaultText: "500 m" })).toBe("1.5 km");
    });

    it("localizeEntityName resolves menu defaults and runtime overrides for both EN and ZH", () => {
      const preset = {
        id: "multi-model-rain12",
        name: "{model-name: ECMWF_HR} Rain12",
        name_en: "{model-name: ECMWF_HR} Rain12",
        name_zh: "{model-name: ECMWF_HR} 12小时降水",
      };
      expect(localizeEntityName(preset, "en")).toBe("ECMWF_HR Rain12");
      expect(localizeEntityName(preset, "zh")).toBe("ECMWF_HR 12小时降水");
      expect(localizeEntityName(preset, "en", { model: "BEIJING_MR" })).toBe("BEIJING_MR Rain12");
      expect(localizeEntityName(preset, "zh", { model: "BEIJING_MR" })).toBe("BEIJING_MR 12小时降水");
    });
  });

  describe("3. Window Title Fix (No Conflicting Model Suffixes)", () => {
    it("renders BEIJING_MR Rain12 instead of ECMWF Rain12 (BEIJING_MR) in single and multi-model split modes", () => {
      const rain12Group = {
        id: "multi-model-rain12",
        name: "{model-name: ECMWF_HR} Rain12",
        name_en: "{model-name: ECMWF_HR} Rain12",
        name_zh: "{model-name: ECMWF_HR} 12小时降水",
        isObservation: false,
        hasLevel: false,
        layers: [{ id: "rain12", type: "contour", model: "BEIJING_MR", element: "RAIN12" }],
      };

      const win = {
        id: "win-1",
        winIdx: 1,
        model: "BEIJING_MR",
        period: 84,
        forecastCycle: "26121100",
        isObservation: false,
        autoAllocation: "model",
        activeGroup: rain12Group,
      };

      const titleEn = computeFullWindowTitle(win, null, true);
      expect(titleEn).toStartWith("BEIJING_MR Rain12 [Valid:");
      expect(titleEn).not.toContain("ECMWF");
      expect(titleEn).not.toContain("(BEIJING_MR)");

      setGlobalLocale("zh");
      const titleZh = computeFullWindowTitle(win, null, true);
      expect(titleZh).toStartWith("BEIJING_MR 12小时降水 [Valid:");
      expect(titleZh).not.toContain("ECMWF");
      expect(titleZh).not.toContain("(BEIJING_MR)");
    });

    it("updates both model and level cleanly and preserves static ranges like 10-1000hPa", () => {
      const pvortWin = {
        id: "win-pvort",
        winIdx: 0,
        model: "GRAPES_GFS",
        level: 200,
        period: 24,
        forecastCycle: "26121100",
        isObservation: false,
        autoAllocation: "model",
        activeGroup: {
          id: "preset-ecmwf_pvort",
          name: "{model-name: ECMWF_HR} {level: 500hPa} Potential Vorticity (PVORT 10-1000hPa)",
          name_en: "{model-name: ECMWF_HR} {level: 500hPa} Potential Vorticity (PVORT 10-1000hPa)",
          isObservation: false,
          hasLevel: true,
          defaultLevel: 500,
        },
      };

      const title = computeFullWindowTitle(pvortWin, null, true);
      expect(title).toContain("GRAPES_GFS 200hPa Potential Vorticity (PVORT 10-1000hPa)");
      expect(title).not.toContain("ECMWF");
      expect(title).not.toContain("(GRAPES_GFS)");
    });

    it("resolves overlaid multi-dataset windows per dataset group with independent levels", () => {
      const win = { id: "win-ov", winIdx: 0, period: 24, isObservation: true };
      applyPresetToWindow(win, {
        id: "composite-upperair-500",
        name: "{level: 500 hPa} Upper-Air Sounding",
        name_en: "{level: 500 hPa} Upper-Air Sounding",
        isObservation: true,
        hasLevel: true,
        defaultLevel: 500,
        levels: [1000, 850, 700, 500, 200],
        layers: [{ id: "upperair-obs-500", type: "station", model: "UPPER_AIR" }],
      }, 700);
      applyOverlayPresetToWindow(win, {
        id: "preset-fy4b_china_grouped",
        name: "FY-4B CHINA ({level: Ch12})",
        name_en: "FY-4B CHINA ({level: Ch12})",
        isObservation: true,
        hasLevel: true,
        defaultLevel: 12,
        levels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        layers: [{ id: "layer-fy4b", type: "contour", model: "SATELLITE" }],
      }, 13);

      const title = computeFullWindowTitle(win);
      expect(title).toBe("700 hPa Upper-Air Sounding + FY-4B CHINA (Ch13)");
    });

    it("preserves legacy (MODEL) suffix fallback for custom presets without {model-name} templates", () => {
      const win = {
        id: "win-legacy",
        winIdx: 0,
        model: "BEIJING_MR",
        period: 24,
        forecastCycle: "26121100",
        isObservation: false,
        autoAllocation: "model",
        activeGroup: { id: "preset-ecmwf_hr_cape", name: "CAPE", isObservation: false, hasLevel: false },
      };
      const title = computeFullWindowTitle(win, null, true);
      expect(title).toStartWith("CAPE (BEIJING_MR) [Valid:");
    });

    it("produces clean model-specific window titles and datasetGroup headers across all windows in Multi-Model split", () => {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
      const rain12Preset = cfg.presets.find((p) => p.id === "multi-model-rain12");

      const tab = createDefaultTab(1);
      tab.layout = "2x3";
      tab.windows = Array.from({ length: 6 }, (_, i) => createDefaultWindow(i, 1));

      const baseWin = tab.windows[0];
      applyPresetToWindow(baseWin, rain12Preset, null);
      baseWin.forecastCycle = "26121100";
      baseWin.period = 84;

      applyAutoAllocation(tab, "model", baseWin);
      const visible = getVisibleWindows(tab);
      expect(visible.length).toBe(6);

      for (const w of visible) {
        const title = computeFullWindowTitle(w, null, true);
        expect(title).toStartWith(`${w.model} Rain12 [Valid:`);
        expect(title).not.toContain(`(${w.model})`);
        if (w.model !== "ECMWF_HR") {
          expect(title).not.toContain("ECMWF");
        }
        // Focused dataset group descriptor (used by NavBar & LayersPanel) also reflects the allocated model
        const fg = getFocusedDatasetGroup(w);
        expect(fg.model).toBe(w.model);
        expect(localizeEntityName(fg, "en")).toBe(`${w.model} Rain12`);
      }
    });
  });

  describe("4. client/config.json Template Integrity", () => {
    it("uses {model-name} / {level} templates cleanly with zero unresolved braces in EN and ZH", () => {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
      const presets = cfg.presets.filter((p) => p && !p.divider);

      const rain12 = presets.find((p) => p.id === "multi-model-rain12");
      expect(rain12).toBeDefined();
      expect(rain12.name).toBe("{model-name: ECMWF_HR} Rain12");
      expect(rain12.name_zh).toBe("{model-name: ECMWF_HR} 12小时降水");

      const c500 = presets.find((p) => p.id === "composite-500hpa");
      expect(c500.name).toContain("{model-name: ECMWF_HR}");
      expect(c500.name).toContain("{level: 500hPa}");

      for (const preset of presets) {
        const en = localizeEntityName(preset, "en");
        const zh = localizeEntityName(preset, "zh");
        expect(en).not.toContain("{");
        expect(en).not.toContain("}");
        expect(zh).not.toContain("{");
        expect(zh).not.toContain("}");
      }
    });
  });
});
