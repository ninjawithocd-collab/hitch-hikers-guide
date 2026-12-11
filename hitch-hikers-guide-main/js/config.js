// Static configuration: billing types (SKUs), modes, and prices.
// Prices are first-tier list prices per 1,000 requests; verify against
// https://developers.google.com/maps/billing-and-pricing/pricing and edit here.
(function (root) {
  const SKUS = {
    routesEssentials: {
      label: 'Routes: Compute Routes Essentials',
      unit: 'request',
      freeMonthly: 10000,
      dailyDefault: 320,
      pricePer1000: 5,
    },
    routesPro: {
      label: 'Routes: Compute Routes Pro',
      unit: 'request',
      freeMonthly: 5000,
      dailyDefault: 160,
      pricePer1000: 10,
    },
    dynamicMaps: {
      label: 'Dynamic Maps',
      unit: 'map load',
      freeMonthly: 10000,
      dailyDefault: 320,
      pricePer1000: 7,
    },
    placesAutocomplete: {
      label: 'Places Autocomplete',
      unit: 'request',
      freeMonthly: 10000,
      dailyDefault: 320,
      pricePer1000: 2.83,
    },
  };

  // Ordered from cheapest to most precise. `needs` = calls per plan by SKU.
  const MODES = {
    saving: {
      label: 'Cost saving',
      spacingM: 1500,
      maxCandidates: 12,
      localSearch: false,
      needs: { routesEssentials: 14, routesPro: 0 },
    },
    moderate: {
      label: 'Moderate',
      spacingM: 800,
      maxCandidates: 30,
      localSearch: false,
      needs: { routesEssentials: 31, routesPro: 1 },
    },
    precise: {
      label: 'Most precise',
      spacingM: 400,
      maxCandidates: 60,
      localSearch: true,
      needs: { routesEssentials: 65, routesPro: 1 },
    },
  };
  const MODE_ORDER = ['saving', 'moderate', 'precise'];
  const DEFAULT_MODE = 'moderate';

  const BILLING_TZ = 'America/Los_Angeles';

  const api = { SKUS, MODES, MODE_ORDER, DEFAULT_MODE, BILLING_TZ };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HHGConfig = api;
})(typeof window !== 'undefined' ? window : globalThis);
