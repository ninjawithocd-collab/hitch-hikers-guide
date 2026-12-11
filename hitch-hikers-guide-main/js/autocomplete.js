// Address autocomplete dropdown. Waits for a minimum number of characters and a pause
// in typing before each request, caches results per text, cancels stale requests, and
// remembers the chosen place ID on the input (input.dataset.placeId).
(function (root) {
  // opts: { google, getSettings(), getBias(), onNote(text), doc, newToken() }
  function attach(input, opts) {
    const doc = opts.doc || root.document;
    const newToken = opts.newToken || (() => (root.crypto && root.crypto.randomUUID ? root.crypto.randomUUID() : String(Math.random()).slice(2)));
    const cache = new Map();
    let token = newToken(), timer = null, ctrl = null, items = [], active = -1, seq = 0, chosenText = null;

    const box = doc.createElement('div');
    box.className = 'ac-box'; box.hidden = true; box.setAttribute('role', 'listbox');
    input.parentNode.style.position = 'relative';
    input.parentNode.append(box);
    input.setAttribute('autocomplete', 'off');

    function close() { box.hidden = true; items = []; active = -1; box.replaceChildren(); }
    function note(text) {
      box.replaceChildren(); items = []; active = -1;
      const n = doc.createElement('div'); n.className = 'ac-note'; n.textContent = text;
      box.append(n); box.hidden = false;
    }
    function render() {
      box.replaceChildren();
      items.forEach((it, i) => {
        const row = doc.createElement('div');
        row.className = 'ac-item' + (i === active ? ' active' : '');
        row.setAttribute('role', 'option');
        const a = doc.createElement('strong'); a.textContent = it.main;
        row.append(a);
        if (it.secondary) { const b = doc.createElement('span'); b.textContent = ' ' + it.secondary; row.append(b); }
        row.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
        box.append(row);
      });
      box.hidden = !items.length;
    }
    function choose(i) {
      const it = items[i]; if (!it) return;
      input.value = it.text || it.main;
      chosenText = input.value;
      input.dataset.placeId = it.placeId;
      token = newToken();                        // a pick ends the session
      close();
      input.dispatchEvent(new root.Event('ac-pick', { bubbles: true }));
    }

    async function lookup(text) {
      const s = opts.getSettings();
      if (cache.has(text)) { items = cache.get(text); active = -1; render(); return; }
      if (ctrl) ctrl.abort();
      ctrl = new root.AbortController();
      const my = ++seq;
      try {
        const res = await opts.google.autocomplete({ input: text, sessionToken: token, bias: opts.getBias && opts.getBias(), signal: ctrl.signal });
        if (my !== seq) return;
        cache.set(text, res); items = res; active = -1;
        if (!res.length) note('No suggestions.'); else render();
      } catch (e) {
        if (my !== seq || (e && e.name === 'AbortError')) return;
        if (e && e.info) note('Autocomplete limit reached (' + e.info.used + ' of ' + e.info.limit + '). Type the full address, or lat,lng.');
        else note('Autocomplete unavailable: ' + (e.message || e));
        if (opts.onNote) opts.onNote(e);
      }
    }

    input.addEventListener('input', () => {
      if (chosenText !== null && input.value !== chosenText) { delete input.dataset.placeId; chosenText = null; }
      clearTimeout(timer);
      if (ctrl) { ctrl.abort(); ctrl = null; }
      seq++;
      const s = opts.getSettings();
      const text = input.value.trim();
      if (!s.acOn || text.length < s.acMinChars || /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(text)) { close(); return; }
      timer = setTimeout(() => lookup(text), s.acPauseMs);
    });
    input.addEventListener('keydown', (e) => {
      if (box.hidden || !items.length) return;
      if (e.key === 'ArrowDown') { active = (active + 1) % items.length; render(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; render(); e.preventDefault(); }
      else if (e.key === 'Enter' && active >= 0) { choose(active); e.preventDefault(); }
      else if (e.key === 'Escape') close();
    });
    input.addEventListener('blur', () => setTimeout(close, 150));

    return { close, _lookup: lookup };
  }

  const api = { attach };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HHGAutocomplete = api;
})(typeof window !== 'undefined' ? window : globalThis);
