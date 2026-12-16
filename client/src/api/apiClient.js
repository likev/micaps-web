// apiClient.js - Unified REST and Binary fetch wrappers with 3-minute TTL prefetch cache
//
// NOTE (reviewed, intentional):
// - Eviction is TTL + LRU size cap (MAX_DATA_CACHE_ENTRIES). Heap pressure was
//   observed in split mode (windows x layers x files warming grids inside one
//   TTL window), so insertion-order eviction now bounds the worst case while
//   reads refresh recency. Short TTL (3 min) still bounds lifetime.
// - setCacheTTL(0) disables caching (writes are guarded by `ttl > 0`), it
//   does NOT mean "expire immediately". No live callers set a custom TTL;
//   effective TTL is always DEFAULT_CACHE_TTL_MS.

// Same-origin by default (production dist is served by the Go server on :8088).
// Dev (`vite`) uses vite.config.js server.proxy for /api; override with
// VITE_API_BASE=http://localhost:8088 (build-time) or window.__MICAPS_API_BASE__.
function resolveBaseUrl() {
  try {
    const fromVite = typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE;
    if (fromVite) return String(fromVite).replace(/\/+$/, "");
  } catch {}
  try {
    if (typeof window !== "undefined" && window.__MICAPS_API_BASE__) {
      return String(window.__MICAPS_API_BASE__).replace(/\/+$/, "");
    }
  } catch {}
  return "";
}

const BASE_URL = resolveBaseUrl();

// 3 minutes TTL in milliseconds (180,000 ms)
export const DEFAULT_CACHE_TTL_MS = 3 * 60 * 1000;

let currentCacheTTLMs = DEFAULT_CACHE_TTL_MS;

// In-memory data cache: url -> { data, type: "json" | "binary", cachedAt: number, expiresAt: number }
const dataCache = new Map();

// Insertion-ordered Map used as an LRU: reads refresh recency (delete + set)
// and writes evict oldest-first beyond MAX_DATA_CACHE_ENTRIES.
export const MAX_DATA_CACHE_ENTRIES = 64;

// In-flight requests map: url -> Promise
const inflightRequests = new Map();

// Server-warmed items cache: key -> expiresAt (5 minutes TTL)
export const SERVER_WARMED_TTL_MS = 5 * 60 * 1000;
const serverWarmed = new Map();

export function isServerWarmed(key, now = Date.now()) {
  const exp = serverWarmed.get(key);
  if (!exp) return false;
  if (now > exp) {
    serverWarmed.delete(key);
    return false;
  }
  return true;
}

export function markServerWarmed(key, now = Date.now()) {
  serverWarmed.set(key, now + SERVER_WARMED_TTL_MS);
}

function enforceDataCacheCap() {
  while (dataCache.size > MAX_DATA_CACHE_ENTRIES) {
    const oldest = dataCache.keys().next().value;
    if (oldest === undefined) break;
    dataCache.delete(oldest);
  }
}

function cloneJson(data) {
  if (data === null || typeof data !== "object") return data;
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(data);
    } catch {}
  }
  return JSON.parse(JSON.stringify(data));
}

export function setCacheTTL(ttlMs) {
  // NOTE: 0 disables caching (see module header); it does not mean "expire now".
  currentCacheTTLMs = typeof ttlMs === "number" && ttlMs >= 0 ? ttlMs : DEFAULT_CACHE_TTL_MS;
}

export function getCacheTTL() {
  return currentCacheTTLMs;
}

export function clearDataCache() {
  dataCache.clear();
  inflightRequests.clear();
  serverWarmed.clear();
}

export function pruneExpiredCache(now = Date.now()) {
  let prunedCount = 0;
  for (const [url, entry] of dataCache.entries()) {
    if (now > entry.expiresAt) {
      dataCache.delete(url);
      prunedCount++;
    }
  }
  for (const [key, exp] of serverWarmed.entries()) {
    if (now > exp) {
      serverWarmed.delete(key);
    }
  }
  return prunedCount;
}

export function getCachedEntry(url, now = Date.now()) {
  let entry = dataCache.get(url);
  if (!entry && (url.includes("/api/data/grid") || url.includes("/api/data/grid/binary"))) {
    try {
      const parsed = new URL(url, "http://localhost");
      const pathParam = parsed.searchParams.get("path");
      const fileParam = parsed.searchParams.get("file");
      const levelParam = parsed.searchParams.get("level");
      const pathLevel = pathParam ? pathParam.match(/\/(\d+)$/)?.[1] : null;

      if (pathParam && fileParam) {
        if (!levelParam && pathLevel) {
          // Caller omitted level, but path has level (e.g. TMP/500).
          // Check if cached with level=<pathLevel>
          entry = dataCache.get(buildUrl(parsed.pathname, { path: pathParam, file: fileParam, level: pathLevel }));
        } else if (levelParam && pathLevel && levelParam === pathLevel) {
          // Caller passed level redundant with path level; check if cached without level
          entry = dataCache.get(buildUrl(parsed.pathname, { path: pathParam, file: fileParam }));
        }
      }
    } catch {}
  }
  if (!entry) return null;
  if (now > entry.expiresAt) {
    dataCache.delete(url);
    return null;
  }
  // Refresh LRU recency so hot entries survive size eviction.
  dataCache.delete(url);
  dataCache.set(url, entry);
  return entry;
}

export function isCached(endpoint, params = {}, now = Date.now()) {
  const url = buildUrl(endpoint, params);
  return getCachedEntry(url, now) !== null;
}

export function getCacheStats() {
  pruneExpiredCache();
  return {
    size: dataCache.size,
    inflightCount: inflightRequests.size,
    keys: Array.from(dataCache.keys()),
    ttlMs: currentCacheTTLMs,
  };
}

function makeAbortError() {
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

export async function fetchJson(endpoint, params = {}, options = {}) {
  const url = buildUrl(endpoint, params);
  const bypassCache = Boolean(options.bypassCache);
  const ttl = typeof options.ttl === "number" ? options.ttl : currentCacheTTLMs;
  const signal = options?.signal;

  if (!bypassCache) {
    const cached = getCachedEntry(url);
    if (cached) {
      return cloneJson(cached.data);
    }

    if (signal?.aborted) {
      throw makeAbortError();
    }

    if (inflightRequests.has(url)) {
      const pendingData = await raceWithAbort(inflightRequests.get(url), signal);
      return cloneJson(pendingData);
    }
  } else if (signal?.aborted) {
    throw makeAbortError();
  }

  const fetchPromise = (async () => {
    try {
      const fetchOpts = {
        headers: {
          Accept: "application/json",
        },
      };
      if (signal) {
        fetchOpts.signal = signal;
      }
      const resp = await fetch(url, fetchOpts);

      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} fetching ${url}: ${resp.statusText}`);
      }

      const data = await resp.json();
      if (!bypassCache && ttl > 0) {
        const now = Date.now();
        dataCache.set(url, {
          data,
          type: "json",
          cachedAt: now,
          expiresAt: now + ttl,
        });
        enforceDataCacheCap();
      }
      return cloneJson(data);
    } finally {
      if (inflightRequests.get(url) === fetchPromise) {
        inflightRequests.delete(url);
      }
    }
  })();

  if (!bypassCache && !signal) {
    inflightRequests.set(url, fetchPromise);
  }

  return await fetchPromise;
}

export async function fetchBinary(endpoint, params = {}, options = {}) {
  const url = buildUrl(endpoint, params);
  const bypassCache = Boolean(options.bypassCache);
  const ttl = typeof options.ttl === "number" ? options.ttl : currentCacheTTLMs;
  const signal = options?.signal;

  if (!bypassCache) {
    const cached = getCachedEntry(url);
    if (cached && cached.data instanceof ArrayBuffer) {
      return cached.data.slice(0);
    }

    if (signal?.aborted) {
      throw makeAbortError();
    }

    if (inflightRequests.has(url)) {
      const buf = await raceWithAbort(inflightRequests.get(url), signal);
      return buf instanceof ArrayBuffer ? buf.slice(0) : buf;
    }
  } else if (signal?.aborted) {
    throw makeAbortError();
  }

  const fetchPromise = (async () => {
    try {
      const fetchOpts = {
        headers: {
          Accept: "application/octet-stream",
        },
      };
      if (signal) {
        fetchOpts.signal = signal;
      }
      const resp = await fetch(url, fetchOpts);

      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} fetching binary ${url}: ${resp.statusText}`);
      }

      const buf = await resp.arrayBuffer();
      if (!bypassCache && ttl > 0) {
        const now = Date.now();
        dataCache.set(url, {
          data: buf,
          type: "binary",
          cachedAt: now,
          expiresAt: now + ttl,
        });
        enforceDataCacheCap();
      }
      return buf;
    } finally {
      if (inflightRequests.get(url) === fetchPromise) {
        inflightRequests.delete(url);
      }
    }
  })();

  if (!bypassCache && !signal) {
    inflightRequests.set(url, fetchPromise);
  }

  const result = await fetchPromise;
  return result instanceof ArrayBuffer ? result.slice(0) : result;
}

export function buildUrl(endpoint, params = {}) {
  let [basePath, existingQuery] = endpoint.split("?");
  const cleanEndpoint = basePath.startsWith("/") ? basePath : `/${basePath}`;
  const query = new URLSearchParams(existingQuery || "");

  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      query.set(k, String(v));
    }
  }

  // Sort keys alphabetically for stable cache keys
  const sortedParams = new URLSearchParams();
  const sortedKeys = Array.from(new Set(query.keys())).sort();
  for (const k of sortedKeys) {
    for (const v of query.getAll(k)) {
      sortedParams.append(k, v);
    }
  }

  const qs = sortedParams.toString();
  return qs ? `${BASE_URL}${cleanEndpoint}?${qs}` : `${BASE_URL}${cleanEndpoint}`;
}

// Background pruning every 60s (pauses while tab is hidden)
if (typeof setInterval !== "undefined") {
  const pruneInterval = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    pruneExpiredCache();
  }, 60000);
  if (pruneInterval?.unref) {
    pruneInterval.unref();
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        pruneExpiredCache();
      }
    });
  }
}
