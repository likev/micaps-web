// titleTemplate.js - Template parser and resolver for menu/window titles
// Supports `{model-name: ECMWF_HR}` / `{model: ECMWF_HR}` and `{level: 500 hPa}` / `{level: 500hPa}` / `{level: Ch12}`.

const MODEL_TOKEN_RE = /\{\s*(?:model-name|model)(?:\s*:\s*([^}]+))?\s*\}/gi;
const LEVEL_TOKEN_RE = /\{\s*level(?:\s*:\s*([^}]+))?\s*\}/gi;

const NON_NWP_MODELS = new Set([
  "SURFACE",
  "SURFACE_PLOT",
  "SURFACE_ANALYSIS",
  "UPPER_AIR",
  "SATELLITE",
  "SWAN_PRODUCT",
  "RADAR",
  "CLDAS",
  "EVENT",
  "PROFILER",
]);

export function hasModelTemplate(text) {
  if (typeof text !== "string" || !text) return false;
  MODEL_TOKEN_RE.lastIndex = 0;
  return MODEL_TOKEN_RE.test(text);
}

export function hasLevelTemplate(text) {
  if (typeof text !== "string" || !text) return false;
  LEVEL_TOKEN_RE.lastIndex = 0;
  return LEVEL_TOKEN_RE.test(text);
}

export function hasTitleTemplates(text) {
  return hasModelTemplate(text) || hasLevelTemplate(text);
}

/**
 * Extracts structured metadata (default model and default level/unit)
 * declared inside a menu title template string.
 */
export function parseTitleTemplates(text) {
  const result = {
    hasModel: false,
    defaultModel: null,
    hasLevel: false,
    defaultLevel: null,
    levelUnit: null,
    levelCompact: false,
  };
  if (typeof text !== "string" || !text) return result;

  MODEL_TOKEN_RE.lastIndex = 0;
  const mMatch = MODEL_TOKEN_RE.exec(text);
  if (mMatch) {
    result.hasModel = true;
    const def = (mMatch[1] || "").trim();
    if (def) result.defaultModel = def;
  }

  LEVEL_TOKEN_RE.lastIndex = 0;
  const lMatch = LEVEL_TOKEN_RE.exec(text);
  if (lMatch) {
    result.hasLevel = true;
    const def = (lMatch[1] || "").trim();
    if (def) {
      const hpaMatch = def.match(/^(\d+(?:\.\d+)?)(\s*)hPa$/i);
      const chMatch = def.match(/^(Ch|C)(\s*)(\d+)$/i);
      const meterMatch = def.match(/^(\d+(?:\.\d+)?)(\s*)(km|m)$/i);
      const numMatch = def.match(/^(\d+(?:\.\d+)?)$/);
      if (hpaMatch) {
        result.defaultLevel = Number(hpaMatch[1]);
        result.levelUnit = "hPa";
        result.levelCompact = hpaMatch[2].length === 0;
      } else if (chMatch) {
        result.defaultLevel = Number(chMatch[3]);
        result.levelUnit = chMatch[1];
        result.levelCompact = chMatch[2].length === 0;
      } else if (meterMatch) {
        const val = Number(meterMatch[1]);
        result.defaultLevel = meterMatch[3].toLowerCase() === "km" ? val * 1000 : val;
        result.levelUnit = meterMatch[3];
        result.levelCompact = meterMatch[2].length === 0;
      } else if (numMatch) {
        result.defaultLevel = Number(numMatch[1]);
      }
    }
  }

  return result;
}

function isFy4Entity(entity) {
  if (!entity || typeof entity !== "object") return false;
  return Boolean(
    entity.id?.toLowerCase?.().includes("fy4") ||
    entity.path?.toUpperCase?.().includes("FY4") ||
    (Array.isArray(entity.levels) && entity.levels.length === 15 && entity.levels[0] === 1)
  );
}

function isMeterEntity(entity) {
  if (!entity || typeof entity !== "object") return false;
  return Boolean(
    entity.id?.toLowerCase?.().includes("tdmosaic") ||
    entity.path?.toUpperCase?.().includes("TDMOSAIC") ||
    (Array.isArray(entity.levels) && entity.levels.some((l) => Number(l) > 1050))
  );
}

/**
 * Formats a runtime vertical level value to match the style of a `{level: ...}` token default.
 */
export function formatLevelToken(level, { defaultText = "", entity = null } = {}) {
  if (level === null || level === undefined || level === "") return defaultText || "";
  const rawDef = String(defaultText || "").trim();

  if (rawDef) {
    const hpaMatch = rawDef.match(/^(\d+(?:\.\d+)?)(\s*)(hPa)$/i);
    if (hpaMatch) {
      return `${level}${hpaMatch[2]}${hpaMatch[3]}`;
    }
    const chMatch = rawDef.match(/^(Ch|C)(\s*)(\d+)$/i);
    if (chMatch) {
      const padLen = chMatch[3].length;
      const numStr = padLen > 1 ? String(level).padStart(padLen, "0") : String(level);
      return `${chMatch[1]}${chMatch[2]}${numStr}`;
    }
    const meterMatch = rawDef.match(/^(\d+(?:\.\d+)?)(\s*)(km|m)$/i);
    if (meterMatch) {
      const num = Number(level);
      if (Number.isFinite(num)) {
        if (num >= 1000) {
          const km = (num / 1000).toFixed(num % 1000 === 0 ? 0 : 1);
          return `${km}${meterMatch[2]}km`;
        }
        return `${num}${meterMatch[2]}m`;
      }
      return `${level}${meterMatch[2]}${meterMatch[3]}`;
    }
    if (/^\d+(?:\.\d+)?$/.test(rawDef)) {
      return String(level);
    }
  }

  if (isFy4Entity(entity)) {
    return `Ch${String(level).padStart(2, "0")}`;
  }
  if (isMeterEntity(entity)) {
    const num = Number(level);
    if (Number.isFinite(num)) {
      return num >= 1000 ? `${(num / 1000).toFixed(num % 1000 === 0 ? 0 : 1)} km` : `${num} m`;
    }
    return `${level} m`;
  }
  return `${level} hPa`;
}

function inferEntityModel(entity) {
  if (!entity || typeof entity !== "object") return null;
  if (entity.model) return entity.model;
  if (Array.isArray(entity.layers)) {
    const found = entity.layers.find((l) => l?.model);
    if (found?.model) return found.model;
  }
  return null;
}

/**
 * Resolves `{model-name: ...}`, `{model: ...}`, and `{level: ...}` placeholders in a title string.
 * When no runtime model/level override is provided (e.g. inside the Preset Menu),
 * placeholders resolve cleanly to their declared defaults.
 */
export function resolveTitleTemplate(template, ctx = {}) {
  if (typeof template !== "string" || !template) return template || "";
  if (!template.includes("{")) return template;

  const entity = ctx?.entity || null;
  const runtimeModel = ctx?.model ? String(ctx.model).trim() : "";
  const hasRuntimeLevel = ctx?.level !== null && ctx?.level !== undefined && ctx?.level !== "";

  let out = template.replace(MODEL_TOKEN_RE, (_full, defRaw) => {
    const defVal = (defRaw || "").trim();
    const defIsNonNwp = defVal ? NON_NWP_MODELS.has(defVal.toUpperCase()) : false;
    const runtimeIsNonNwp = runtimeModel ? NON_NWP_MODELS.has(runtimeModel.toUpperCase()) : false;

    if (runtimeModel && (!runtimeIsNonNwp || defIsNonNwp)) {
      return runtimeModel;
    }
    if (defVal) return defVal;
    const inferred = inferEntityModel(entity);
    if (inferred && (!NON_NWP_MODELS.has(String(inferred).toUpperCase()) || defIsNonNwp)) {
      return String(inferred);
    }
    return "";
  });

  out = out.replace(LEVEL_TOKEN_RE, (_full, defRaw) => {
    const defVal = (defRaw || "").trim();
    if (hasRuntimeLevel) {
      return formatLevelToken(ctx.level, { defaultText: defVal, entity });
    }
    if (defVal) return defVal;
    const entityLvl = entity?.level ?? entity?.defaultLevel;
    if (entityLvl !== null && entityLvl !== undefined && entityLvl !== "") {
      return formatLevelToken(entityLvl, { defaultText: defVal, entity });
    }
    return "";
  });

  return out.replace(/\s{2,}/g, " ").trim();
}
