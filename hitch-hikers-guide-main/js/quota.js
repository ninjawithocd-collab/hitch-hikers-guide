// Quota guard: counts API usage per SKU per limit window and per billing month,
// and refuses calls past the limits. Storage and clock are injectable for tests.
(function (root) {
  const C = root.HHGConfig;
  const DAY_MS = 86400000;

  const DEFAULT_SETTINGS = {
    apiKey: '',
    mapId: '',
    limitsOn: true,
    windowDays: 1,
    windowAnchor: null, // 'YYYY-MM-DD' local date the window length was saved
    monthlyCap: true,
    limits: {}, // sku -> number (overrides default); absent = default
    exitBufferMin: 2,
    acOn: true,
    acMinChars: 5,
    acPauseMs: 1000,
    modeParams: {}, // mode -> {spacingM, maxCandidates}
  };

  // ---- date helpers -------------------------------------------------------

  function pad(n) { return String(n).padStart(2, '0'); }
  function localDateStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function dayIndex(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
  }
  function indexToDateStr(idx) { return new Date(idx * DAY_MS).toISOString().slice(0, 10); }
  function localMidnight(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  // Wall-clock parts of an instant in the billing time zone.
  const fmtCache = {};
  function tzParts(date, tz) {
    const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }));
    const o = {};
    for (const p of f.formatToParts(date)) if (p.type !== 'literal') o[p.type] = Number(p.value);
    return o;
  }
  // The instant at which the zone's wall clock reads y-m-01 00:00 (m is 1-based, may be 13).
  function monthStartInstant(y, m, tz) {
    let guess = Date.UTC(y, m - 1, 1, 8);
    for (let i = 0; i < 3; i++) {
      const p = tzParts(new Date(guess), tz);
      const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess;
      guess = Date.UTC(y, m - 1, 1) - offset;
    }
    return new Date(guess);
  }
  function billingMonth(now) {
    const p = tzParts(now, C.BILLING_TZ);
    const key = p.year + '-' + pad(p.month);
    const start = monthStartInstant(p.year, p.month, C.BILLING_TZ);
    const nextY = p.month === 12 ? p.year + 1 : p.year;
    const nextM = p.month === 12 ? 1 : p.month + 1;
    const end = monthStartInstant(nextY, nextM, C.BILLING_TZ);
    return { key, start, end };
  }

  // ---- the guard ----------------------------------------------------------

  function create(opts) {
    opts = opts || {};
    const storage = opts.storage;
    const clock = opts.now || (() => new Date());
    const SETTINGS_KEY = 'hhg:settings';

    function read(key, fallback) {
      try {
        const raw = storage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (e) { return fallback; }
    }
    function write(key, val) {
      try { storage.setItem(key, JSON.stringify(val)); } catch (e) { /* storage unavailable */ }
    }

    function getSettings() {
      const s = Object.assign({}, DEFAULT_SETTINGS, read(SETTINGS_KEY, {}));
      s.limits = Object.assign({}, s.limits);
      if (!s.windowAnchor) s.windowAnchor = localDateStr(clock());
      return s;
    }
    function saveSettings(patch) {
      const cur = getSettings();
      const next = Object.assign({}, cur, patch);
      if (patch.windowDays !== undefined) {
        const w = Math.floor(Number(patch.windowDays));
        next.windowDays = w >= 1 ? w : 1;
        if (next.windowDays !== cur.windowDays) next.windowAnchor = localDateStr(clock());
      }
      write(SETTINGS_KEY, next);
      return next;
    }

    function currentWindow() {
      const s = getSettings();
      const today = dayIndex(localDateStr(clock()));
      const anchor = dayIndex(s.windowAnchor);
      const w = s.windowDays;
      const startIdx = anchor + Math.floor((today - anchor) / w) * w;
      const startStr = indexToDateStr(startIdx);
      const endStr = indexToDateStr(startIdx + w);
      return { key: startStr, start: localMidnight(startStr), end: localMidnight(endStr), days: w };
    }
    const windowKey = (w) => 'quota:window:' + w.key;
    const monthKey = (m) => 'quota:month:' + m.key;

    function defaultLimit(sku, windowDays) {
      const sk = C.SKUS[sku];
      return Math.min(sk.dailyDefault * windowDays, sk.freeMonthly);
    }
    function limitFor(sku) {
      const s = getSettings();
      const v = s.limits[sku];
      return typeof v === 'number' && v >= 0 ? v : defaultLimit(sku, s.windowDays);
    }

    function usage() {
      const w = currentWindow();
      const m = billingMonth(clock());
      return { window: read(windowKey(w), {}), month: read(monthKey(m), {}), w, m };
    }

    // Count first, then the caller sends. Returns {ok:true} or {ok:false, reason, ...}.
    function consume(sku, units) {
      units = units === undefined ? 1 : units;
      if (!C.SKUS[sku]) throw new Error('Unknown SKU: ' + sku);
      const s = getSettings();
      const u = usage();
      const wUsed = u.window[sku] || 0;
      const mUsed = u.month[sku] || 0;
      if (s.limitsOn) {
        const limit = limitFor(sku);
        if (wUsed + units > limit) return { ok: false, reason: 'window', sku, used: wUsed, limit };
        const free = C.SKUS[sku].freeMonthly;
        if (s.monthlyCap && mUsed + units > free) return { ok: false, reason: 'month', sku, used: mUsed, limit: free };
      }
      u.window[sku] = wUsed + units;
      u.month[sku] = mUsed + units;
      write(windowKey(u.w), u.window);
      write(monthKey(u.m), u.month);
      return { ok: true };
    }

    // How much is left right now for a SKU (Infinity when limits are off).
    function remaining(sku) {
      const s = getSettings();
      const u = usage();
      const wLeft = Math.max(0, limitFor(sku) - (u.window[sku] || 0));
      const mLeft = Math.max(0, C.SKUS[sku].freeMonthly - (u.month[sku] || 0));
      if (!s.limitsOn) return { window: Infinity, month: Infinity, left: Infinity };
      const left = s.monthlyCap ? Math.min(wLeft, mLeft) : wLeft;
      return { window: wLeft, month: s.monthlyCap ? mLeft : Infinity, left };
    }

    // needs: {sku: units}. Reports per-SKU fit; `fits` is false only when limits are on.
    function estimate(needs) {
      const s = getSettings();
      const rows = [];
      let fits = true;
      for (const sku of Object.keys(needs)) {
        const need = needs[sku];
        if (!need) continue;
        const r = remaining(sku);
        const ok = !s.limitsOn || need <= r.left;
        if (!ok) fits = false;
        rows.push({ sku, need, left: r.left, ok });
      }
      return { fits, rows, limitsOn: s.limitsOn };
    }

    // Most accurate mode at or below `preferred` that fits; null if none.
    function bestFittingMode(preferred, needsFor) {
      const order = C.MODE_ORDER;
      const needs = needsFor || ((m) => C.MODES[m].needs);
      for (let i = order.indexOf(preferred); i >= 0; i--) {
        if (estimate(needs(order[i])).fits) return order[i];
      }
      return null;
    }

    // Month-to-date view for the usage panel.
    function monthReport() {
      const u = usage();
      const now = clock().getTime();
      const total = u.m.end - u.m.start;
      const elapsed = Math.max(now - u.m.start.getTime(), 1);
      const rows = Object.keys(C.SKUS).map((sku) => {
        const sk = C.SKUS[sku];
        const used = u.month[sku] || 0;
        const projected = Math.round(used * total / elapsed);
        const over = Math.max(0, projected - sk.freeMonthly);
        return { sku, label: sk.label, used, free: sk.freeMonthly, projected, estCost: over / 1000 * sk.pricePer1000 };
      });
      return { rows, resetsAt: u.m.end, monthKey: u.m.key };
    }

    function windowReport() {
      const u = usage();
      const s = getSettings();
      const rows = Object.keys(C.SKUS).map((sku) => ({
        sku, label: C.SKUS[sku].label, used: u.window[sku] || 0, limit: limitFor(sku),
        isDefault: !(typeof s.limits[sku] === 'number'),
      }));
      return { rows, resetsAt: u.w.end, days: u.w.days, limitsOn: s.limitsOn };
    }

    return { getSettings, saveSettings, consume, remaining, estimate, bestFittingMode,
      monthReport, windowReport, limitFor, defaultLimit, currentWindow };
  }

  const api = { create, billingMonth, DEFAULT_SETTINGS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HHGQuota = api;
})(typeof window !== 'undefined' ? window : globalThis);
