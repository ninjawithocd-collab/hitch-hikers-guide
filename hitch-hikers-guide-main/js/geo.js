// Geometry and route timing: polyline decoding, distance along a route,
// timeAt(distance), and candidate drop-off point generation.
(function (root) {
  const R = 6371008.8;
  const toRad = (x) => x * Math.PI / 180;

  function haversine(a, b) {
    const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function decodePolyline(str) {
    const out = [];
    let i = 0, lat = 0, lng = 0;
    while (i < str.length) {
      for (let k = 0; k < 2; k++) {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
        const d = (res & 1) ? ~(res >> 1) : (res >> 1);
        if (k === 0) lat += d; else lng += d;
      }
      out.push({ lat: lat / 1e5, lng: lng / 1e5 });
    }
    return out;
  }

  function encodePolyline(points) {
    let out = '', pLat = 0, pLng = 0;
    const enc = (v) => {
      v = v < 0 ? ~(v << 1) : v << 1;
      let s = '';
      while (v >= 32) { s += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; }
      return s + String.fromCharCode(v + 63);
    };
    for (const p of points) {
      const la = Math.round(p.lat * 1e5), ln = Math.round(p.lng * 1e5);
      out += enc(la - pLat) + enc(ln - pLng);
      pLat = la; pLng = ln;
    }
    return out;
  }

  // "123s" or "123.5s" -> seconds. Missing (proto3 zero) -> 0.
  function parseDuration(d) {
    if (typeof d === 'number') return d;
    if (typeof d === 'string') { const v = parseFloat(d); return isNaN(v) ? 0 : v; }
    return 0;
  }

  const HIGHWAY_TEXT = /highway|freeway|interchange|expressway|motorway|toll road/i;
  const RAMP_MANEUVER = /RAMP|MERGE|FORK/;

  // route: one Routes API route with legs[].steps[] (polyline, staticDuration, ...).
  // Durations are static; they are scaled so the end time equals route.duration
  // (which carries the traffic estimate).
  function buildRoute(route) {
    const steps = [].concat(...(route.legs || []).map((l) => l.steps || []));
    if (!steps.length) throw new Error('The driver route has no steps.');
    const staticTotal = steps.reduce((s, st) => s + parseDuration(st.staticDuration), 0);
    const totalDurS = parseDuration(route.duration) || staticTotal;
    const scale = staticTotal > 0 && totalDurS > 0 ? totalDurS / staticTotal : 1;

    const points = [], dist = [], t = [], outSteps = [];
    let cumD = 0, cumT = 0;
    for (const st of steps) {
      let pts = decodePolyline((st.polyline && st.polyline.encodedPolyline) || '');
      if (pts.length < 2) {
        const s = st.startLocation && st.startLocation.latLng, e = st.endLocation && st.endLocation.latLng;
        if (!s || !e) throw new Error('A driver route step has no geometry.');
        pts = [{ lat: s.latitude, lng: s.longitude }, { lat: e.latitude, lng: e.longitude }];
      }
      const dur = parseDuration(st.staticDuration) * scale;
      const local = [0];
      for (let j = 1; j < pts.length; j++) local[j] = local[j - 1] + haversine(pts[j - 1], pts[j]);
      const L = local[local.length - 1];
      const skipFirst = points.length > 0 && haversine(points[points.length - 1], pts[0]) < 1;
      const startIdx = skipFirst ? points.length - 1 : points.length;
      for (let j = skipFirst ? 1 : 0; j < pts.length; j++) {
        points.push(pts[j]);
        dist.push(cumD + local[j]);
        t.push(cumT + (L > 0 ? dur * local[j] / L : (j === pts.length - 1 ? dur : 0)));
      }
      const ni = st.navigationInstruction || {};
      outSteps.push({
        startIdx, endIdx: points.length - 1,
        startDist: cumD, endDist: cumD + L, durS: dur, distM: L,
        speedKmh: dur > 0 ? (L / dur) * 3.6 : 0,
        maneuver: ni.maneuver || '', instr: ni.instructions || '',
      });
      cumD += L; cumT += dur;
    }

    function segAt(d) {
      let lo = 0, hi = dist.length - 1;
      d = Math.max(0, Math.min(d, dist[hi]));
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (dist[mid] <= d) lo = mid; else hi = mid; }
      const span = dist[hi] - dist[lo];
      return { lo, hi, f: span > 0 ? (d - dist[lo]) / span : 0 };
    }
    return {
      points, dist, t, steps: outSteps,
      totalDist: dist[dist.length - 1], totalDurS: t[t.length - 1], scale,
      timeAtDist(d) { const s = segAt(d); return t[s.lo] + (t[s.hi] - t[s.lo]) * s.f; },
      pointAtDist(d) {
        const s = segAt(d), a = points[s.lo], b = points[s.hi];
        return { lat: a.lat + (b.lat - a.lat) * s.f, lng: a.lng + (b.lng - a.lng) * s.f };
      },
      stepIndexAt(d) {
        for (let i = 0; i < outSteps.length; i++) if (d <= outSteps[i].endDist + 1e-6) return i;
        return outSteps.length - 1;
      },
      // Path from the start to distance d (inclusive), for drawing the car leg.
      pathTo(d) {
        const s = segAt(d);
        return points.slice(0, s.lo + 1).concat([this.pointAtDist(d)]);
      },
    };
  }

  const isRampManeuver = (st) => RAMP_MANEUVER.test(st.maneuver);
  // A step we cannot stop on: fast road (judged only on steps long enough to be meaningful),
  // ramp/merge/fork, or the instruction mentions a highway or interchange.
  function isHighwayStep(st) {
    return (st.distM >= 300 && st.speedKmh > 70) || isRampManeuver(st) || HIGHWAY_TEXT.test(st.instr);
  }

  function hintFor(st) {
    const line = String(st.instr || '').split('\n')[0].replace(/<[^>]*>/g, '').trim();
    const m = /\b(?:onto|on)\s+(.+)$/i.exec(line);
    return m ? 'on ' + m[1] : (line || null);
  }

  // opts: spacingM (gap fill spacing S), maxCandidates (N), minGapM (merge distance, default 200).
  // Returns candidates ordered along the route; the last one is C itself.
  function candidates(model, opts) {
    const S = opts.spacingM, N = Math.max(1, opts.maxCandidates), minGap = opts.minGapM || 200;
    const total = model.totalDist, steps = model.steps;
    const pick = [];

    // (a) step boundaries that are not highway-type, merged when closer than minGap
    const boundaries = [];
    for (let i = 0; i < steps.length - 1; i++) {
      if (isHighwayStep(steps[i]) || isRampManeuver(steps[i + 1])) continue;
      boundaries.push({ dist: steps[i].endDist, step: i, kind: 'junction' });
    }
    let last = 0;
    for (const b of boundaries) {
      if (b.dist - last >= minGap && total - b.dist >= minGap) { pick.push(b); last = b.dist; }
    }

    // (b) fill gaps wider than S with evenly spaced points that are not on highway steps
    const anchors = [0].concat(pick.map((p) => p.dist), [total]);
    const filled = [];
    for (let k = 0; k < anchors.length - 1; k++) {
      const a = anchors[k], b = anchors[k + 1], gap = b - a;
      if (gap <= S) continue;
      const n = Math.ceil(gap / S) - 1;
      for (let j = 1; j <= n; j++) {
        const d = a + gap * j / (n + 1);
        const si = model.stepIndexAt(d);
        if (isHighwayStep(steps[si])) continue;
        if (d - a < minGap || b - d < minGap) continue;
        filled.push({ dist: d, step: si, kind: 'fill' });
      }
    }
    let list = pick.concat(filled).sort((x, y) => x.dist - y.dist);

    // Cap at N including C: keep evenly spaced candidates.
    const keep = N - 1;
    if (list.length > keep) {
      const out = [];
      if (keep > 0) {
        for (let k = 0; k < keep; k++) out.push(list[keep === 1 ? Math.floor(list.length / 2) : Math.round(k * (list.length - 1) / (keep - 1))]);
      }
      list = out;
    }

    const result = list.map((c) => decorate(model, c, false));
    result.push(decorate(model, { dist: total, step: steps.length - 1, kind: 'end' }, true));
    result.forEach((c, i) => { c.id = i; });
    return result;
  }

  function decorate(model, c, isEnd) {
    const p = model.pointAtDist(c.dist);
    return {
      dist: c.dist, lat: p.lat, lng: p.lng, tSec: model.timeAtDist(c.dist),
      step: c.step, kind: c.kind, isEnd, hint: hintFor(model.steps[c.step]),
    };
  }

  // A candidate at an arbitrary distance along the route (used by local search).
  function makeCandidate(model, dist, kind) {
    const d = Math.max(0, Math.min(dist, model.totalDist));
    const c = decorate(model, { dist: d, step: model.stepIndexAt(d), kind: kind || 'local' }, false);
    c.onHighway = isHighwayStep(model.steps[c.step]);
    return c;
  }

  const api = { makeCandidate, haversine, decodePolyline, encodePolyline, parseDuration, buildRoute, candidates, isHighwayStep };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HHGGeo = api;
})(typeof window !== 'undefined' ? window : globalThis);
