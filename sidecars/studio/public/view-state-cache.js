(function (global) {
  'use strict';

  function cloneSnapshot(value, depth = 0) {
    if (value === null || typeof value !== 'object') return value;
    if (depth > 4) return undefined;
    if (Array.isArray(value)) {
      return value.map((item) => cloneSnapshot(item, depth + 1));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype && Object.getPrototypeOf(proto) !== null) {
      return value;
    }
    const out = {};
    for (const key of Object.keys(value)) {
      const cloned = cloneSnapshot(value[key], depth + 1);
      if (cloned !== undefined) out[key] = cloned;
    }
    return out;
  }

  function defaultNormalizeKey(p) {
    const raw = String(p || '');
    const isWin = /^[a-zA-Z]:[\\/]|^[\\/]{2}/.test(raw) || raw.includes('\\');
    const norm = raw.replace(/\\/g, '/');
    return isWin ? norm.toLowerCase() : norm;
  }

  function createViewStateCache({ maxEntries = 100, normalizeKey } = {}) {
    const limit = Number.isFinite(maxEntries) && maxEntries > 0 ? Math.floor(maxEntries) : 100;
    const keyFn =
      typeof normalizeKey === 'function'
        ? normalizeKey
        : (p) => (global.WSShared?.pathKey ? global.WSShared.pathKey(p) : defaultNormalizeKey(p));
    const entries = new Map();

    function resolveKey(filePath) {
      if (!filePath) return '';
      return String(keyFn(filePath) || '');
    }

    return {
      get(filePath) {
        const key = resolveKey(filePath);
        if (!key || !entries.has(key)) return null;
        const val = entries.get(key);
        entries.delete(key);
        entries.set(key, val);
        return cloneSnapshot(val);
      },
      set(filePath, snapshot) {
        const key = resolveKey(filePath);
        if (!key || !snapshot || typeof snapshot !== 'object') return;
        const cloned = cloneSnapshot(snapshot);
        if (!cloned || typeof cloned !== 'object') return;
        if (entries.has(key)) entries.delete(key);
        entries.set(key, cloned);
        while (entries.size > limit) {
          const oldestKey = entries.keys().next().value;
          if (oldestKey === undefined) break;
          entries.delete(oldestKey);
        }
      },
      delete(filePath) {
        const key = resolveKey(filePath);
        if (!key) return false;
        return entries.delete(key);
      },
      clear() {
        entries.clear();
      },
      has(filePath) {
        const key = resolveKey(filePath);
        return Boolean(key && entries.has(key));
      },
      size() {
        return entries.size;
      },
    };
  }

  global.WSModules = global.WSModules || {};
  global.WSModules.createViewStateCache = createViewStateCache;
})(window);
