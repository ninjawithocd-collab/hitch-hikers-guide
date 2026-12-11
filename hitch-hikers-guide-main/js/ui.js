// Milestone 1 UI: form shell, usage estimate, settings dialog, monthly usage panel,
// and the map loader (counted as a Dynamic Maps load).
(function () {
  const C = window.HHGConfig;
  const quota = HHGQuota.create({ storage: safeStorage() });
  const google_ = HHGGoogle.create(quota, { getKey: () => quota.getSettings().apiKey });

  const $ = (id) => document.getElementById(id);
  function el(tag, props, children) {
    const n = document.createElement(tag);
    Object.assign(n, props || {});
    for (const c of children || []) n.append(c);
    return n;
  }
  function safeStorage() {
    try { const s = window.localStorage; s.getItem('x'); return s; }
    catch (e) {
      const m = {};
      return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } };
    }
  }
  const fmtN = (n) => (n === Infinity ? '∞' : n.toLocaleString());
  const fmtTime = (d) => d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

  let selectedMode = C.DEFAULT_MODE;

  // ---- form ---------------------------------------------------------------

  const needsFor = (mode) => HHGPlanner.modeNeeds(quota.getSettings(), mode);

  function renderModes() {
    const box = $('modes');
    box.replaceChildren();
    for (const id of C.MODE_ORDER) {
      const input = el('input', { type: 'radio', name: 'mode', value: id, checked: id === selectedMode });
      input.addEventListener('change', () => { selectedMode = id; renderEstimate(); });
      const need = needsFor(id);
      box.append(el('label', {}, [
        input,
        el('span', { className: 'seg-name' }, [C.MODES[id].label]),
        el('span', { className: 'seg-sub' }, ['up to ' + (need.routesEssentials + need.routesPro) + ' requests']),
      ]));
    }
  }

  function renderEstimate() {
    const p = $('estimate');
    p.replaceChildren();
    const est = quota.estimate(needsFor(selectedMode));
    const parts = est.rows.map((r) => C.SKUS[r.sku].label.replace('Routes: Compute Routes ', '') + ': needs ' + r.need + ', ' + fmtN(r.left) + ' left');
    p.append('Estimated usage: ' + parts.join('; ') + '. ');
    if (!est.limitsOn) {
      p.append(el('span', {}, ['Limits are off; shown for information.']));
    } else if (est.fits) {
      p.append(el('span', { className: 'ok' }, ['Fits.']));
    } else {
      const alt = quota.bestFittingMode(selectedMode, needsFor);
      const msg = alt
        ? C.MODES[selectedMode].label + ' does not fit; run in ' + C.MODES[alt].label + ' mode instead?'
        : 'Not enough usage left in this window for any mode.';
      p.append(el('span', { className: 'bad' }, [msg]));
    }
  }

  function renderBanner() {
    $('banner').hidden = quota.getSettings().limitsOn;
  }

  // ---- monthly usage panel ------------------------------------------------

  function renderMonth() {
    const rep = quota.monthReport();
    const box = $('month-rows');
    box.replaceChildren();
    for (const r of rep.rows) {
      const pct = Math.min(100, (r.used / r.free) * 100);
      const bar = el('div', { className: 'bar' }, [el('span', { className: r.used > r.free ? 'over' : '' })]);
      bar.firstChild.style.width = pct + '%';
      let sub = 'Projected month end: ' + fmtN(r.projected);
      if (r.estCost > 0) sub += ' · est. over-free cost $' + r.estCost.toFixed(2);
      box.append(el('div', { className: 'usage-row' }, [
        el('div', { className: 'top' }, [el('span', { className: 'name' }, [r.label]), el('span', {}, [fmtN(r.used) + ' / ' + fmtN(r.free)])]),
        bar,
        el('div', { className: 'sub' }, [sub]),
      ]));
    }
    const note = $('month-note');
    note.replaceChildren(
      'Counted from this device only. Resets ' + fmtTime(rep.resetsAt) + ' (1st of the month, midnight Pacific). Prices are first-tier estimates. ',
      el('a', { href: 'https://console.cloud.google.com/billing', target: '_blank', rel: 'noopener' }, ['Cloud Console billing report']),
      ' is the official figure.'
    );
  }

  // ---- settings dialog ----------------------------------------------------

  function openSettings() {
    const s = quota.getSettings();
    $('s-key').value = s.apiKey;
    $('s-mapid').value = s.mapId || '';
    $('s-limits-on').checked = s.limitsOn;
    $('s-month-cap').checked = s.monthlyCap;
    $('s-window').value = s.windowDays;
    $('s-buffer').value = s.exitBufferMin;
    $('s-ac-on').checked = s.acOn;
    $('s-ac-min').value = s.acMinChars;
    $('s-ac-pause').value = s.acPauseMs;
    renderLimitRows();
    renderModeRows(s);
    $('t-result').textContent = '';
    $('settings').showModal();
  }

  function renderLimitRows() {
    const box = $('s-limit-rows');
    box.replaceChildren(el('div', { className: 'limit-row col-head' }, [el('span', {}, ['Per-window limit (0 disables)']), el('span', {}, ['Limit']), el('span', {}, ['Used'])]));
    const rep = quota.windowReport();
    for (const r of rep.rows) {
      const input = el('input', { type: 'number', min: 0, step: 1, value: r.limit });
      input.dataset.sku = r.sku;
      box.append(el('div', { className: 'limit-row' }, [el('span', {}, [r.label]), input, el('span', { className: 'used' }, [String(r.used)])]));
    }
    $('s-window-note').textContent = 'Window of ' + rep.days + ' day(s) resets ' + fmtTime(rep.resetsAt) + '.';
  }

  function renderModeRows(s) {
    const box = $('s-mode-rows');
    box.replaceChildren(el('div', { className: 'mode-row col-head' }, [el('span', {}, ['Mode']), el('span', {}, ['Spacing S (m)']), el('span', {}, ['Max N'])]));
    for (const id of C.MODE_ORDER) {
      const m = C.MODES[id];
      const p = (s.modeParams && s.modeParams[id]) || {};
      const sp = el('input', { type: 'number', min: 50, step: 50, value: p.spacingM || m.spacingM });
      const mx = el('input', { type: 'number', min: 1, step: 1, value: p.maxCandidates || m.maxCandidates });
      sp.dataset.mode = id; sp.dataset.field = 'spacingM';
      mx.dataset.mode = id; mx.dataset.field = 'maxCandidates';
      box.append(el('div', { className: 'mode-row' }, [el('span', {}, [m.label]), sp, mx]));
    }
  }

  function saveSettings() {
    const limits = {};
    for (const i of document.querySelectorAll('#s-limit-rows input')) {
      const v = Number(i.value);
      const def = quota.defaultLimit(i.dataset.sku, Math.max(1, Math.floor(Number($('s-window').value)) || 1));
      if (i.value !== '' && v >= 0 && v !== def) limits[i.dataset.sku] = Math.floor(v);
    }
    const modeParams = {};
    for (const i of document.querySelectorAll('#s-mode-rows input')) {
      const v = Number(i.value);
      if (v > 0) (modeParams[i.dataset.mode] = modeParams[i.dataset.mode] || {})[i.dataset.field] = v;
    }
    const prevKey = quota.getSettings().apiKey;
    const key = $('s-key').value.trim();
    quota.saveSettings({
      apiKey: key,
      mapId: $('s-mapid').value.trim(),
      limitsOn: $('s-limits-on').checked,
      monthlyCap: $('s-month-cap').checked,
      windowDays: $('s-window').value,
      exitBufferMin: Math.max(0, Number($('s-buffer').value) || 0),
      acOn: $('s-ac-on').checked,
      acMinChars: Math.max(1, Math.floor(Number($('s-ac-min').value)) || 5),
      acPauseMs: Math.max(0, Number($('s-ac-pause').value) || 0),
      limits, modeParams,
    });
    refresh();
    if (key !== prevKey) loadMap();
  }

  async function fire(units) {
    const sku = $('t-sku').value;
    try {
      await google_.fakeCall(sku, units);
      $('t-result').textContent = 'Counted ' + units + ' fake ' + C.SKUS[sku].label + ' call(s).';
    } catch (e) {
      const i = e.info || {};
      $('t-result').textContent = 'Refused (' + (i.reason || 'error') + '): used ' + i.used + ' of ' + i.limit + '.';
    }
    renderLimitRows();
    refresh();
  }

  // ---- map ----------------------------------------------------------------

  let mapLoaded = false;
  function loadMap() {
    const key = quota.getSettings().apiKey;
    const msg = $('map-msg');
    if (!key) { msg.hidden = false; msg.textContent = 'Enter your Google API key in settings to load the map.'; return; }
    if (mapLoaded) { msg.hidden = false; msg.textContent = 'Reload the page to use the new API key.'; return; }
    const r = quota.consume('dynamicMaps', 1);
    if (!r.ok) { msg.hidden = false; msg.textContent = 'Map not loaded: Dynamic Maps limit reached (' + r.used + ' of ' + r.limit + ').'; return; }
    mapLoaded = true;
    window.gm_authFailure = () => { msg.hidden = false; msg.textContent = 'Google rejected the API key (check key restrictions and enabled APIs).'; };
    window.__hhgMapReady = async () => {
      try {
        const { Map } = await google.maps.importLibrary('maps');
        const { AdvancedMarkerElement } = await google.maps.importLibrary('marker');
        MapKit.Marker = AdvancedMarkerElement;
        MapKit.map = new Map($('map'), {
          center: { lat: 40.7128, lng: -74.0060 }, zoom: 11, clickableIcons: false,
          mapId: quota.getSettings().mapId || 'DEMO_MAP_ID', colorScheme: 'FOLLOW_SYSTEM',
          disableDefaultUI: true, zoomControl: true, gestureHandling: 'greedy',
          zoomControlOptions: { position: google.maps.ControlPosition.RIGHT_BOTTOM },
        });
        MapKit.map.addListener('click', (ev) => setFieldFromMap(ev.latLng.lat(), ev.latLng.lng()));
        msg.hidden = true;
        if (lastPrepared) { draw(lastPrepared, lastResult); if (selectedOpt) showOption(selectedOpt); }
      } catch (e) { msg.hidden = false; msg.textContent = 'Map failed to load: ' + e.message; }
    };
    const s = document.createElement('script');
    s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&loading=async&callback=__hhgMapReady';
    s.async = true;
    s.onerror = () => { msg.hidden = false; msg.textContent = 'Could not load the Google Maps script.'; };
    msg.hidden = false; msg.textContent = 'Loading map…';
    document.head.append(s);
    refresh();
  }

  // ---- map drawing ----------------------------------------------------------

  const MapKit = { map: null, Marker: null };
  const layers = { route: [], cands: [], pins: [], result: [] };
  let lastPrepared = null, lastResult = null, selectedOpt = null;

  function clearLayer(name) {
    for (const o of layers[name]) { if (typeof o.setMap === 'function') o.setMap(null); else o.map = null; }
    layers[name] = [];
  }
  const COLORS = { a: '#0f9d6b', b: '#e5484d', c: '#e08a00', d: '#0f766e', route: '#8d9bb0', walk: '#475569', fallbackLine: '#6d28d9' };

  // Padding so routes are framed in the part of the map not covered by the panel.
  function mapPad() {
    if (window.innerWidth > 760) return { top: 48, right: 48, bottom: 48, left: 448 };
    return { top: 40, right: 28, bottom: Math.round(window.innerHeight * 0.62) + 24, left: 28 };
  }

  function dot(color, size, title) {
    const d = document.createElement('div');
    d.style.cssText = 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;background:' + color +
      ';border:2px solid #fff;box-shadow:0 1px 4px rgba(15,23,42,.45);transform:translateY(50%);';
    if (title) d.title = title;
    return d;
  }
  // A teardrop pin with a letter, anchored at its tip.
  function pin(color, letter, title) {
    const d = document.createElement('div');
    d.innerHTML = '<svg width="34" height="44" viewBox="0 0 32 42" style="display:block;filter:drop-shadow(0 3px 4px rgba(15,23,42,.4))">' +
      '<path d="M16 1C7.7 1 1 7.6 1 15.8 1 26.5 16 41 16 41S31 26.5 31 15.8C31 7.6 24.3 1 16 1z" fill="' + color + '" stroke="#fff" stroke-width="2"/>' +
      '<text x="16" y="21.5" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="14" font-weight="700" fill="#fff">' + letter + '</text></svg>';
    if (title) d.title = title;
    return d;
  }
  function addMarker(layer, pos, content, title) {
    layers[layer].push(new MapKit.Marker({ map: MapKit.map, position: pos, content, title: title || '' }));
  }
  // A line with a white casing underneath, so routes stay readable on any map style.
  function addLine(layer, path, color, weight, z) {
    layers[layer].push(new google.maps.Polyline({ map: MapKit.map, path, strokeColor: '#ffffff', strokeOpacity: 0.95, strokeWeight: weight + 4, zIndex: z, geodesic: false }));
    layers[layer].push(new google.maps.Polyline({ map: MapKit.map, path, strokeColor: color, strokeOpacity: 1, strokeWeight: weight, zIndex: z + 1 }));
  }

  function candColor(res, c) {
    if (!res) return '#64748b';
    const o = res.options.find((x) => x.job.cand === c);
    if (!o) return '#a8b2c1';
    const arrs = res.options.filter((x) => x.job.cand).map((x) => x.arrivalMs);
    const min = Math.min(...arrs), max = Math.max(...arrs);
    const t = max > min ? (o.arrivalMs - min) / (max - min) : 0;
    return 'hsl(' + Math.round(150 * (1 - t)) + ',62%,44%)';   // green earliest, red latest
  }

  function draw(prep, res) {
    if (!MapKit.map || !MapKit.Marker) return;
    clearLayer('route'); clearLayer('cands'); clearLayer('pins'); clearLayer('result');
    const m = prep.model;
    addLine('route', m.points, COLORS.route, 5, 1);
    for (const c of prep.cands) {
      if (c.isEnd) continue;
      addMarker('cands', { lat: c.lat, lng: c.lng }, dot(candColor(res, c), 11, candTitle(prep, c, res)), candTitle(prep, c, res));
    }
    addMarker('pins', m.points[0], pin(COLORS.a, 'A', 'A: start'), 'A: start');
    addMarker('pins', m.points[m.points.length - 1], pin(COLORS.c, 'C', 'C: the driver\'s destination'), 'C: the driver\'s destination');
    const b = new google.maps.LatLngBounds();
    m.points.forEach((p) => b.extend(p));
    MapKit.map.fitBounds(b, mapPad());
  }

  // Show one option: car leg A→D, the transit legs D→B, and markers for D and B.
  function showOption(opt) {
    clearLayer('result');
    if (!MapKit.map || !MapKit.Marker || !lastPrepared) return;
    const bounds = new google.maps.LatLngBounds();
    const add = (path) => path.forEach((p) => bounds.extend(p));
    const c = opt.job.cand;
    if (c) {
      const car = lastPrepared.model.pathTo(c.dist);
      addLine('result', car, COLORS.d, 7, 5);
      add(car);
      if (!c.isEnd) addMarker('result', { lat: c.lat, lng: c.lng }, pin(COLORS.d, 'D', 'Get out here'), 'Get out here');
    }
    let endPt = null;
    for (const st of opt.drawSteps) {
      if (st.path.length < 2) continue;
      add(st.path); endPt = st.path[st.path.length - 1];
      if (st.mode === 'TRANSIT') addLine('result', st.path, st.color || COLORS.fallbackLine, 6, 8);
      else layers.result.push(new google.maps.Polyline({ map: MapKit.map, path: st.path, strokeOpacity: 0, zIndex: 8,
        icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: COLORS.walk, scale: 3 }, offset: '0', repeat: '10px' }] }));
    }
    if (endPt) addMarker('result', endPt, pin(COLORS.b, 'B', 'B: my destination'), 'B: my destination');
    if (!bounds.isEmpty()) MapKit.map.fitBounds(bounds, mapPad());
  }
  function candTitle(prep, c, res) {
    let t = (c.hint || (c.lat.toFixed(4) + ', ' + c.lng.toFixed(4))) + ' · car passes ' + fmtClock(prep.departMs + c.tSec * 1000);
    const o = res && res.options.find((x) => x.job.cand === c);
    if (o) t += ' · arrive at B ' + fmtClock(o.arrivalMs);
    return t;
  }

  // ---- click-on-map sets the focused address field ----------------------------

  let lastField = 'from-a';
  function setFieldFromMap(lat, lng) {
    const order = ['from-a', 'to-b', 'to-c'];
    $(lastField).value = lat.toFixed(5) + ',' + lng.toFixed(5);
    delete $(lastField).dataset.placeId;
    const next = order.find((id) => !$(id).value.trim());
    if (next) { lastField = next; $(next).focus(); }
  }

  // ---- planning ---------------------------------------------------------------

  const fmtClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function setStatus(text, isError, frac) {
    const s = $('status');
    s.textContent = text;
    s.className = 'status' + (isError ? ' error' : (text ? ' busy' : ''));
    if (typeof frac === 'number') {
      const bar = el('div', { className: 'progress' }, [el('span')]);
      bar.firstChild.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
      s.append(bar);
    }
  }
  function errorText(e) {
    if (e instanceof HHGGoogle.QuotaError) {
      const i = e.info;
      return 'Stopped by the ' + (i.reason === 'month' ? 'monthly free-tier cap' : 'usage limit') + ' for ' +
        C.SKUS[i.sku].label + ' (' + i.used + ' of ' + i.limit + ' used).';
    }
    if (e instanceof HHGGoogle.RoutesError) return 'Google Routes API: ' + e.message + (e.status ? ' (HTTP ' + e.status + ')' : '');
    return e.message || String(e);
  }

  function readInput() {
    // A picked suggestion is sent as its place ID; typed text and lat,lng go as typed.
    const val = (id) => { const i = $(id), t = i.value.trim(); return t && i.dataset.placeId ? { placeId: i.dataset.placeId } : t; };
    const origin = val('from-a'), dest = val('to-b'), driverDest = val('to-c');
    if (!origin || !dest || !driverDest) throw new Error('Enter A, B and C.');
    const departMs = $('depart').value ? new Date($('depart').value).getTime() : Date.now();
    if (isNaN(departMs)) throw new Error('Departure time is not valid.');
    const now = Date.now();
    if (departMs < now - 7 * 86400000) throw new Error('Departure is more than 7 days in the past.');
    if (departMs > now + 100 * 86400000) throw new Error('Departure is more than 100 days ahead.');
    return { origin, dest, driverDest, departMs, mode: selectedMode };
  }

  let busy = false;
  async function runPlan(e) {
    e.preventDefault();
    if (busy) return;
    let input;
    try { input = readInput(); } catch (err) { setStatus(err.message, true); return; }

    // Pre-flight: compare the mode's calls with what is left; offer a cheaper mode that fits.
    const est = quota.estimate(needsFor(input.mode));
    if (!est.fits) {
      const alt = quota.bestFittingMode(input.mode, needsFor);
      const need = est.rows.filter((r) => !r.ok).map((r) => r.need + ' ' + C.SKUS[r.sku].label.replace('Routes: Compute Routes ', '') + ' (' + fmtN(r.left) + ' left)').join(', ');
      const s = $('status'); s.className = 'status error'; s.replaceChildren();
      s.append(C.MODES[input.mode].label + ' needs ' + need + '. ');
      if (alt) {
        const b = el('button', { type: 'button' }, ['Run in ' + C.MODES[alt].label + ' mode']);
        b.addEventListener('click', () => {
          selectedMode = alt; renderModes(); renderEstimate();
          $('trip-form').requestSubmit();
        });
        s.append(b);
      } else s.append('No mode fits. Raise a limit in settings or wait for the reset.');
      return;
    }

    busy = true; $('plan-btn').disabled = true;
    $('results').hidden = true; lastResult = null; selectedOpt = null;
    setStatus('Fetching the driver route…', false, 0.02);
    try {
      const res = await HHGPlanner.plan({
        google: google_, settings: quota.getSettings(),
        onPrepared: (prep) => { lastPrepared = prep; draw(prep); setStatus('Driver route ready. Checking transit from ' + prep.cands.length + ' drop-off points…', false, 0.08); },
        onProgress: (done, total) => setStatus('Checking transit options… ' + done + ' of ' + total, false, 0.08 + 0.92 * done / total),
      }, input);
      lastPrepared = res.prep; lastResult = res;
      draw(res.prep, res);
      showResults(res);
      setStatus('');
    } catch (err) {
      setStatus(errorText(err), true);
    } finally {
      busy = false; $('plan-btn').disabled = false; refresh();
    }
  }

  // ---- results list -----------------------------------------------------------

  function optTitle(o, res) {
    const k = o.job.kind, c = o.job.cand;
    if (k === 'transit-only') return 'Transit all the way from A';
    if (k === 'ride-to-end') return 'Ride to C, then transit';
    return 'Get out ' + (c.hint || ('near ' + c.lat.toFixed(4) + ', ' + c.lng.toFixed(4))) + ' at ' + fmtClock(res.prep.departMs + c.tSec * 1000);
  }
  function optLines(o) {
    if (!o.lines.length) return 'Walk the whole way';
    const first = o.lines[0];
    return 'Take ' + o.lines.map((l) => l.name).join(' → ') + (first.from ? ' from ' + first.from : '') +
      (o.boardMs ? ' at ' + fmtClock(o.boardMs) : '') + (o.transfers ? ' (' + o.transfers + ' transfer' + (o.transfers > 1 ? 's' : '') + ')' : '');
  }
  function savedText(o) {
    if (o.savedMin === null || o.job.kind === 'transit-only') return null;
    if (o.savedMin > 0) return el('span', { className: 'chip earlier' }, [o.savedMin + ' min earlier than transit only']);
    if (o.savedMin < 0) return el('span', { className: 'chip later' }, [(-o.savedMin) + ' min later than transit only']);
    return el('span', { className: 'chip' }, ['same as transit only']);
  }

  // A vertical timeline for one option: ride, get out, each transit leg, arrive.
  function renderJourney(o, res) {
    const prep = res.prep, c = o.job.cand, steps = [];
    const T = (ms) => fmtClock(ms);
    if (c) {
      const exitMs = prep.departMs + c.tSec * 1000;
      steps.push({ cls: 'start car', time: prep.departMs, title: 'Ride with the driver', sub: 'From A' });
      steps.push({ cls: 'exit', time: exitMs, title: c.isEnd ? 'Arrive at C with the driver' : 'Get out ' + (c.hint || 'here'),
        sub: o.boardMs ? 'Board in ' + Math.max(0, Math.round((o.boardMs - exitMs) / 60000)) + ' min' : '' });
    } else {
      steps.push({ cls: 'start', time: o.job.departMs, title: 'Start at A', sub: '' });
    }
    for (const l of o.lines) {
      const chip = el('span', { className: 'lchip' }, [l.name]);
      if (l.color) chip.style.background = l.color; else chip.style.background = COLORS.fallbackLine;
      steps.push({ cls: 'line', time: l.depMs, titleNode: [chip, 'Board' + (l.headsign ? ' toward ' + l.headsign : '')],
        sub: (l.from ? l.from : '') + (l.to ? ' → ' + l.to : '') + (l.arrMs ? ' · ' + T(l.arrMs) : '') });
    }
    if (!o.lines.length) steps.push({ cls: 'walk', time: o.job.departMs, title: 'Walk to B', sub: '' });
    steps.push({ cls: 'end', time: o.arrivalMs, title: 'Arrive at B', sub: '' });
    const box = el('div', { className: 'journey' });
    for (const st of steps) {
      box.append(el('div', { className: 'j-step ' + st.cls }, [
        el('div', { className: 'j-time' }, [T(st.time)]),
        el('div', { className: 'j-rail' }, [el('span', { className: 'j-dot' })]),
        el('div', {}, [el('div', { className: 'j-title' }, st.titleNode || [st.title]), st.sub ? el('div', { className: 'j-sub' }, [st.sub]) : '']),
      ]));
    }
    return box;
  }

  function showResults(res) {
    const box = $('results');
    box.replaceChildren();
    $('welcome').hidden = true;
    const b = res.best;
    if (res.ridingHelps) {
      box.append(el('p', { className: 'headline' }, [
        'Get out ' + (b.job.kind === 'ride-to-end' ? 'at C' : optTitle(b, res).replace(/^Get out /, '')) + ', arrive at B ' + fmtClock(b.arrivalMs) +
        (b.savedMin > 0 ? ' (' + b.savedMin + ' min earlier than transit only).' : '.'),
      ]));
    } else {
      box.append(el('p', { className: 'headline' }, ['Riding does not help: transit from A, arriving ' + fmtClock(b.arrivalMs) + ', is as early as any option.']));
    }
    if (res.partial) {
      const e = res.partialError;
      const why = res.partialReason === 'quota'
        ? 'stopped by the ' + (e.info.reason === 'month' ? 'monthly free-tier cap' : 'usage limit') + ' for ' + C.SKUS[e.info.sku].label
        : 'stopped by a Google error (' + e.message + ')';
      box.append(el('p', { className: 'warn' }, ['Partial result: ' + why + '. Showing the best of ' + res.options.length + ' options found so far.']));
    }
    const notes = [];
    if (res.unreachable) notes.push(res.unreachable + ' drop-off point(s) had no transit route');
    if (res.localSearchPoints) notes.push('local search tested ' + res.localSearchPoints + ' extra point(s) around the best stop' + (res.localImproved ? ' and found a better one' : ''));
    if (notes.length) box.append(el('p', { className: 'note' }, [notes.join('; ') + '.']));

    const journeySlot = el('div', { className: 'journey-slot' });
    box.append(journeySlot);
    let optIndex = 0;
    for (const o of HHGPlanner.displayList(res)) {
      const title = el('div', { className: 'title' }, [optTitle(o, res)]);
      if (o === res.best) title.append(el('span', { className: 'best' }, ['BEST']));
      const main = el('div', { className: 'o-main' }, [title, el('div', { className: 'sub' }, [optLines(o)])]);
      const sv = savedText(o); if (sv) main.append(el('div', { className: 'chipline' }, [sv]));
      const time = el('div', { className: 'o-time' }, [el('span', { className: 'o-lbl' }, ['Arrive']), fmtClock(o.arrivalMs)]);
      const btn = el('button', { type: 'button', className: 'opt' }, [time, main]);
      btn.style.animationDelay = (60 * optIndex++) + 'ms';
      btn.addEventListener('click', () => {
        for (const x of box.querySelectorAll('.opt')) x.classList.remove('selected');
        btn.classList.add('selected');
        selectedOpt = o; showOption(o);
        journeySlot.replaceChildren(renderJourney(o, res));
      });
      box.append(btn);
    }
    box.hidden = false;
    const first = box.querySelector('.opt');
    if (first) first.click();
    if (box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- wiring -------------------------------------------------------------

  function refresh() { renderBanner(); renderModes(); renderEstimate(); renderMonth(); }

  function init() {
    for (const sku of Object.keys(C.SKUS)) $('t-sku').append(el('option', { value: sku }, [C.SKUS[sku].label]));
    const now = new Date(); now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    $('depart').value = now.toISOString().slice(0, 16);

    $('settings-btn').addEventListener('click', openSettings);
    $('s-cancel').addEventListener('click', () => $('settings').close());
    $('settings-form').addEventListener('submit', (e) => { if (e.submitter && e.submitter.id === 's-save') saveSettings(); });
    $('t-fire1').addEventListener('click', () => fire(1));
    $('t-fire10').addEventListener('click', () => fire(10));
    $('trip-form').addEventListener('submit', runPlan);
    $('example-btn').addEventListener('click', () => {
      const ex = { 'from-a': 'Times Square, New York, NY', 'to-b': 'Prospect Park, Brooklyn, NY', 'to-c': 'John F. Kennedy International Airport, Queens, NY' };
      for (const id of Object.keys(ex)) { $(id).value = ex[id]; delete $(id).dataset.placeId; }
      $('plan-btn').focus();
    });
    for (const id of ['from-a', 'to-b', 'to-c']) {
      $(id).addEventListener('focus', () => { lastField = id; });
      HHGAutocomplete.attach($(id), {
        google: google_, getSettings: () => quota.getSettings(),
        getBias: () => { if (!MapKit.map) return null; const c = MapKit.map.getCenter(); return c ? { lat: c.lat(), lng: c.lng() } : null; },
        onNote: refresh,
      });
    }

    renderModes();
    refresh();
    loadMap();
    setInterval(refresh, 60000);
  }

  init();
})();
