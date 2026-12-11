// The algorithm: driver route, candidate drop-off points, one exact transit request
// per candidate, baselines, and ranking by earliest arrival at B.
(function (root) {
  const C = root.HHGConfig, Geo = root.HHGGeo;
  const CONCURRENCY = 6;

  function modeParams(settings, mode) {
    return Object.assign({}, C.MODES[mode], (settings.modeParams && settings.modeParams[mode]) || {});
  }

  const LOCAL_SEARCH_POINTS = 4, LOCAL_SEARCH_ROUNDS = 2, MIN_LOCAL_SEP_M = 150;

  // Upper bound on the calls a plan will make, by billing type, from the mode's settings.
  // Driver route: Essentials without traffic, Pro with it. Transit: one request per
  // candidate (at most N, C included) plus transit-only, plus local-search points.
  function modeNeeds(settings, mode) {
    const p = modeParams(settings, mode);
    const traffic = mode !== 'saving';
    const transit = p.maxCandidates + 1 + (p.localSearch ? LOCAL_SEARCH_POINTS : 0);
    return { routesEssentials: transit + (traffic ? 0 : 1), routesPro: traffic ? 1 : 0 };
  }

  // ctx: { google, settings }; input: { origin, dest, driverDest, departMs, mode }
  async function prepare(ctx, input) {
    const params = modeParams(ctx.settings, input.mode);
    const trafficAware = input.mode !== 'saving';
    const route = await ctx.google.drive({
      origin: input.origin, destination: input.driverDest, departMs: input.departMs, trafficAware,
    });
    if (!route) throw new Error('No driving route found from A to C.');
    const model = Geo.buildRoute(route);
    const cands = Geo.candidates(model, { spacingM: params.spacingM, maxCandidates: params.maxCandidates });
    return { params, trafficAware, route, model, cands, departMs: input.departMs };
  }

  // Reduce a transit route to what ranking and display need.
  // Arrival = arrival at the last transit stop plus any walking after it, because the
  // route's overall duration may or may not include the wait for the first departure.
  function summarizeTransit(route, departMs) {
    const steps = [].concat(...(route.legs || []).map((l) => l.steps || []));
    const transitIdx = [];
    steps.forEach((st, i) => { if (st.transitDetails) transitIdx.push(i); });
    const t = (iso) => Date.parse(iso);

    let arrivalMs;
    if (transitIdx.length) {
      const lastIdx = transitIdx[transitIdx.length - 1];
      const arrStop = steps[lastIdx].transitDetails.stopDetails || {};
      let trailing = 0;
      for (let i = lastIdx + 1; i < steps.length; i++) trailing += Geo.parseDuration(steps[i].staticDuration);
      arrivalMs = t(arrStop.arrivalTime) + trailing * 1000;
    } else {
      arrivalMs = departMs + Geo.parseDuration(route.duration) * 1000;
    }
    if (isNaN(arrivalMs)) return null;

    const lines = transitIdx.map((i) => {
      const d = steps[i].transitDetails, line = d.transitLine || {}, sd = d.stopDetails || {};
      return {
        name: line.nameShort || line.name || (line.vehicle && line.vehicle.name && line.vehicle.name.text) || 'Transit',
        vehicle: (line.vehicle && line.vehicle.type) || '', color: line.color || '',
        headsign: d.headsign || '',
        from: (sd.departureStop && sd.departureStop.name) || '', to: (sd.arrivalStop && sd.arrivalStop.name) || '',
        depMs: t(sd.departureTime), arrMs: t(sd.arrivalTime),
      };
    });
    const walkS = steps.filter((s) => s.travelMode === 'WALK').reduce((a, s) => a + Geo.parseDuration(s.staticDuration), 0);
    return {
      arrivalMs, transfers: Math.max(0, lines.length - 1), lines, walkS,
      boardMs: lines.length ? lines[0].depMs : null,
      drawSteps: steps.map((s) => ({
        mode: s.travelMode, color: (s.transitDetails && s.transitDetails.transitLine && s.transitDetails.transitLine.color) || '',
        path: Geo.decodePolyline((s.polyline && s.polyline.encodedPolyline) || ''),
      })),
    };
  }

  // Run async jobs with a fixed number in flight; `work` returns false to stop issuing new ones.
  async function pool(n, count, work) {
    let next = 0, stopped = false;
    const worker = async () => {
      while (!stopped) {
        const i = next++;
        if (i >= count) return;
        if ((await work(i)) === false) stopped = true;
      }
    };
    await Promise.all(Array.from({ length: Math.min(n, count) }, worker));
  }

  // ctx: { google, settings, onPrepared(prep), onProgress(done, total) }
  async function plan(ctx, input) {
    const G = root.HHGGoogle;
    const prep = await prepare(ctx, input);
    if (ctx.onPrepared) ctx.onPrepared(prep);
    const bufferMs = (typeof ctx.settings.exitBufferMin === 'number' ? ctx.settings.exitBufferMin : 2) * 60000;

    const jobs = [{ kind: 'transit-only', origin: input.origin, departMs: input.departMs, cand: null }]
      .concat(prep.cands.map((c) => ({
        kind: c.isEnd ? 'ride-to-end' : 'candidate', cand: c,
        origin: { lat: c.lat, lng: c.lng }, departMs: input.departMs + c.tSec * 1000 + bufferMs,
      })));

    const results = new Array(jobs.length).fill(null);
    const errors = [];
    let done = 0, quotaErr = null, fatal = null, extraCount = 0;
    const stopped = () => !!(quotaErr || fatal);
    const total = () => jobs.length;

    // Evaluate jobs[i]; returns false when the whole run should stop issuing requests.
    async function evaluate(i) {
      const j = jobs[i];
      try {
        const route = await ctx.google.transit({ origin: j.origin, destination: input.dest, departMs: j.departMs });
        const sum = route ? summarizeTransit(route, j.departMs) : null;
        results[i] = sum ? Object.assign({ job: j }, sum) : { job: j, unreachable: true };
        if (ctx.onProgress) ctx.onProgress(++done, total());
      } catch (e) {
        if (e instanceof G.QuotaError) { quotaErr = quotaErr || e; return false; }
        if (e instanceof G.RoutesError && (e.status === 0 || e.status === 401 || e.status === 403 || e.status === 429)) { fatal = fatal || e; return false; }
        errors.push(e);
        results[i] = { job: j, unreachable: true, error: e.message };
      }
      return true;
    }
    await pool(ctx.concurrency || CONCURRENCY, jobs.length, evaluate);

    // Local search (precise mode): test points halfway between the best drop-off and its
    // neighbours, since the true optimum is often between two samples.
    const bestOf = () => results.filter((r) => r && !r.unreachable)
      .sort((a, b) => a.arrivalMs - b.arrivalMs || a.transfers - b.transfers || jobs.indexOf(a.job) - jobs.indexOf(b.job))[0];
    if (prep.params.localSearch && !stopped()) {
      for (let round = 0; round < LOCAL_SEARCH_ROUNDS && extraCount < LOCAL_SEARCH_POINTS && !stopped(); round++) {
        const best = bestOf();
        if (!best || !best.job.cand) break;           // transit-only is best: nothing to refine
        const known = jobs.filter((j) => j.cand).map((j) => j.cand.dist).sort((a, b) => a - b);
        const at = known.indexOf(best.job.cand.dist);
        const mids = [];
        if (at > 0) mids.push((known[at - 1] + known[at]) / 2);
        if (at < known.length - 1) mids.push((known[at] + known[at + 1]) / 2);
        const fresh = [];
        for (const d of mids) {
          if (extraCount + fresh.length >= LOCAL_SEARCH_POINTS) break;
          if (known.some((k) => Math.abs(k - d) < MIN_LOCAL_SEP_M)) continue;
          const c = Geo.makeCandidate(prep.model, d, 'local');
          if (c.onHighway) continue;
          fresh.push(c);
        }
        if (!fresh.length) break;
        const first = jobs.length;
        for (const c of fresh) {
          jobs.push({ kind: 'candidate', cand: c, local: true, origin: { lat: c.lat, lng: c.lng }, departMs: input.departMs + c.tSec * 1000 + bufferMs });
          results.push(null);
        }
        extraCount += fresh.length;
        await pool(ctx.concurrency || CONCURRENCY, fresh.length, (k) => evaluate(first + k));
      }
    }

    const valid = results.filter((r) => r && !r.unreachable);
    const partial = !!(quotaErr || fatal);
    if (!valid.length) {
      if (quotaErr) throw quotaErr;
      if (fatal) throw fatal;
      if (errors.length) throw errors[0];
      throw new Error('No transit option found from A or from any drop-off point.');
    }

    const order = valid.slice().sort((a, b) => a.arrivalMs - b.arrivalMs || a.transfers - b.transfers || jobs.indexOf(a.job) - jobs.indexOf(b.job));
    const transitOnly = valid.find((r) => r.job.kind === 'transit-only') || null;
    order.forEach((r, i) => {
      r.rank = i + 1;
      r.savedMin = transitOnly ? Math.round((transitOnly.arrivalMs - r.arrivalMs) / 60000) : null;
    });
    const best = order[0];
    return {
      prep, options: order, best, transitOnly,
      rideToEnd: valid.find((r) => r.job.kind === 'ride-to-end') || null,
      ridingHelps: best.job.kind !== 'transit-only',
      partial, partialReason: quotaErr ? 'quota' : (fatal ? 'error' : null), partialError: quotaErr || fatal,
      unreachable: results.filter((r) => r && r.unreachable).length,
      skipped: results.filter((r) => !r).length, total: jobs.length,
      localSearchPoints: extraCount, localImproved: !!(extraCount && best.job.local),
      errors,
    };
  }

  // Best first, then the two baselines, then the next few ranked candidates.
  function displayList(res, extra) {
    const out = [res.best];
    for (const b of [res.transitOnly, res.rideToEnd]) if (b && !out.includes(b)) out.push(b);
    for (const o of res.options) { if (out.length >= 3 + (extra === undefined ? 3 : extra)) break; if (!out.includes(o)) out.push(o); }
    return out;
  }

  const api = { modeNeeds, prepare, plan, summarizeTransit, displayList, modeParams };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HHGPlanner = api;
})(typeof window !== 'undefined' ? window : globalThis);
