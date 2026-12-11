// Google API wrappers. Every call goes through quota.consume() first.
(function (root) {
  const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';

  class QuotaError extends Error {
    constructor(info) {
      super('Quota refused: ' + info.sku + ' (' + info.reason + ')');
      this.info = info;
    }
  }
  // status 0 = no request made (e.g. missing key); otherwise the HTTP status.
  class RoutesError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  const DRIVE_MASK = [
    'routes.duration', 'routes.distanceMeters', 'routes.polyline.encodedPolyline',
    'routes.legs.steps.distanceMeters', 'routes.legs.steps.staticDuration',
    'routes.legs.steps.polyline.encodedPolyline', 'routes.legs.steps.navigationInstruction',
    'routes.legs.steps.startLocation', 'routes.legs.steps.endLocation',
  ].join(',');

  const TRANSIT_MASK = [
    'routes.duration', 'routes.legs.steps.travelMode', 'routes.legs.steps.staticDuration',
    'routes.legs.steps.distanceMeters', 'routes.legs.steps.polyline.encodedPolyline',
    'routes.legs.steps.transitDetails',
  ].join(',');

  const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';

  // A waypoint from an address string, "lat,lng" text, {lat,lng} or {placeId}.
  function toWaypoint(x) {
    if (x && typeof x === 'object' && x.placeId) return { placeId: x.placeId };
    if (x && typeof x === 'object') return { location: { latLng: { latitude: x.lat, longitude: x.lng } } };
    const s = String(x).trim();
    const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(s);
    if (m) return { location: { latLng: { latitude: Number(m[1]), longitude: Number(m[2]) } } };
    return { address: s };
  }

  // opts: { getKey: () => string, fetch }
  function create(quota, opts) {
    opts = opts || {};
    const getKey = opts.getKey || (() => '');
    const fetchFn = opts.fetch || ((...a) => root.fetch(...a));

    // Run `fn` only if the guard allows `units` of `sku`.
    async function guarded(sku, units, fn) {
      const r = quota.consume(sku, units);
      if (!r.ok) throw new QuotaError(r);
      return fn();
    }

    // Fake API for testing the guard: counts, returns nothing useful.
    function fakeCall(sku, units) {
      return guarded(sku, units || 1, async () => ({ fake: true }));
    }

    // One computeRoutes request. Resolves to the first route, or null when there is none.
    async function computeRoutes(sku, body, mask) {
      const key = getKey();
      if (!key) throw new RoutesError(0, 'Enter your Google API key in settings.');
      return guarded(sku, 1, async () => {
        const res = await fetchFn(ROUTES_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': mask },
          body: JSON.stringify(body),
        });
        let data = null;
        try { data = await res.json(); } catch (e) { /* empty body */ }
        if (!res.ok) throw new RoutesError(res.status, (data && data.error && data.error.message) || res.statusText || 'Request failed');
        return (data && data.routes && data.routes[0]) || null;
      });
    }

    // Driver route. Traffic-aware requests bill as Pro, the rest as Essentials.
    function drive(o) {
      const body = {
        origin: toWaypoint(o.origin), destination: toWaypoint(o.destination),
        travelMode: 'DRIVE', polylineEncoding: 'ENCODED_POLYLINE',
        routingPreference: o.trafficAware ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE',
        languageCode: 'en-US', units: 'METRIC',
      };
      // Traffic-aware requests must not be in the past; the traffic estimate is for "now" then.
      if (o.trafficAware) body.departureTime = new Date(Math.max(o.departMs, Date.now() + 30000)).toISOString();
      return computeRoutes(o.trafficAware ? 'routesPro' : 'routesEssentials', body, DRIVE_MASK);
    }

    // Transit route departing at departMs. No traffic options, so it bills as Essentials.
    // Resolves to null when there is no transit route.
    function transit(o) {
      const body = {
        origin: toWaypoint(o.origin), destination: toWaypoint(o.destination),
        travelMode: 'TRANSIT', departureTime: new Date(o.departMs).toISOString(),
        languageCode: 'en-US', units: 'METRIC',
      };
      return computeRoutes('routesEssentials', body, TRANSIT_MASK);
    }

    // Places Autocomplete (New). One request = one counted call. Resolves to
    // [{ placeId, text, main, secondary }].
    async function autocomplete(o) {
      const key = getKey();
      if (!key) throw new RoutesError(0, 'Enter your Google API key in settings.');
      const body = { input: o.input, sessionToken: o.sessionToken };
      if (o.bias) body.locationBias = { circle: { center: { latitude: o.bias.lat, longitude: o.bias.lng }, radius: 50000 } };
      return guarded('placesAutocomplete', 1, async () => {
        const res = await fetchFn(AUTOCOMPLETE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key },
          body: JSON.stringify(body),
          signal: o.signal,
        });
        let data = null;
        try { data = await res.json(); } catch (e) { /* empty body */ }
        if (!res.ok) throw new RoutesError(res.status, (data && data.error && data.error.message) || res.statusText || 'Request failed');
        return ((data && data.suggestions) || []).filter((x) => x.placePrediction).map((x) => {
          const pp = x.placePrediction, sf = pp.structuredFormat || {};
          return {
            placeId: pp.placeId || (pp.place || '').replace(/^places\//, ''),
            text: (pp.text && pp.text.text) || '',
            main: (sf.mainText && sf.mainText.text) || (pp.text && pp.text.text) || '',
            secondary: (sf.secondaryText && sf.secondaryText.text) || '',
          };
        });
      });
    }

    return { guarded, fakeCall, computeRoutes, drive, transit, autocomplete };
  }

  const api = { create, QuotaError, RoutesError, toWaypoint };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HHGGoogle = api;
})(typeof window !== 'undefined' ? window : globalThis);
