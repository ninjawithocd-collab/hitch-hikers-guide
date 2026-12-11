# Hitchhiker's Guide

**Find the best place to hop out of a car.**

You're going from **A** to **B**. A friend is driving from **A** to **C**. You can ride along for part of the way, then switch to public transit. The question is where to get out so that you arrive at B earliest.

Hitchhiker's Guide checks the good places to get out along the driver's route, asks Google for a transit trip to B from each one, and ranks the results by arrival time. It compares them with two baselines: transit all the way from A, and riding to C first.

It's a single static web page. There is no backend and no account. Your browser talks directly to Google with your own API key.

## Features

- **Best drop-off point:** ranks candidate stops by earliest arrival at B, then by fewest transfers.
- **Journey timeline:** ride with the driver, get out, board each line, arrive.
- **Baselines:** shows how much time riding saves compared with transit only, and tells you plainly when riding doesn't help.
- **Three precision modes:** trade accuracy for API cost (see below).
- **Usage guard:** counts every Google call and refuses to go past limits you set, so you stay inside Google's free tier by default.
- **Address autocomplete:** optional, with a minimum length and a typing pause to keep requests low. You can also type `lat,lng` or click the map.
- **Map and results together:** a full-screen map with a floating panel, a bottom sheet on phones, and a dark mode that follows your system.

## How it works

1. Fetch the driver's route from A to C (Routes API).
2. Work out when the car passes every point of that route.
3. Pick candidate drop-off points: road junctions (skipping highway sections and ramps, where a car can't stop), plus evenly spaced points on long stretches. C is always included.
4. For each candidate, ask for the transit trip to B, departing when the car arrives plus a small exit buffer (default 2 minutes).
5. Rank everything by arrival time at B. In *Most precise* mode, test extra points halfway between the best stop and its neighbours.

## Run it

You need Python 3 (any web server works) and a Google API key.

```
python3 -m http.server 8000
```

Then open <http://localhost:8000>. Use `localhost` and keep the port, because your saved settings and the key restriction are tied to that exact address. Opening `index.html` directly with `file://` will not work.

### Get a Google API key

1. In the [Google Cloud Console](https://console.cloud.google.com), create a project and link a billing account. Google Maps Platform requires one, even for free-tier use.
2. Enable these APIs: **Maps JavaScript API**, **Routes API**, and **Places API (New)**.
3. Create an API key under **APIs & Services → Credentials**.
4. Restrict the key:
   - **Website restriction:** `http://localhost:8000/*`
   - **API restriction:** only the three APIs above
5. Set daily quotas for the Routes API and a billing budget alert as a backstop.
6. Open the page, click the gear icon, paste the key, and save.

The key is stored only in your browser (`localStorage`). Optionally, add a **Map ID** in settings to use a custom map style created in the Cloud Console. Reload the page after changing the key or the Map ID.

## Modes

| | Cost saving | Moderate (default) | Most precise |
| --- | --- | --- | --- |
| Driver route | No traffic | Traffic-aware | Traffic-aware |
| Spacing between fill points | 1,500 m | 800 m | 400 m |
| Maximum candidates | 12 | 30 | 60 |
| Local search | No | No | Up to 4 extra points |
| Routes Essentials calls per plan (up to) | 14 | 31 | 65 |
| Routes Pro calls per plan (up to) | 0 | 1 | 1 |

All values are editable in settings. The calls shown are upper bounds. A short route produces fewer candidates and uses fewer calls.

## Usage limits

Every Google call passes through one guard that counts usage per billing type, per limit window, and per billing month.

- **Defaults:** each billing type's monthly free allowance divided by 31, so the defaults keep you on the free tier. These are 320 per day for Routes Essentials, 160 for Routes Pro, and 320 each for Dynamic Maps and Places Autocomplete.
- **Window:** one day by default, configurable to any number of days.
- **Monthly cap:** stops each type at its free allowance per billing month, which resets on the 1st at midnight Pacific time.
- **Before a plan runs:** the page compares the mode's calls with what is left, and offers the most accurate mode that still fits.
- **During a plan:** if a limit is hit midway, you keep the best result found so far, marked as partial.
- **Turning limits off:** usage is still counted and shown, but nothing is blocked.

The counters live in your browser, so they are per device and can be cleared. They are a convenience, not a guarantee. The Cloud Console quotas are the real backstop.

## Privacy

- Nothing is sent anywhere except to Google (`maps.googleapis.com`, `routes.googleapis.com` and `places.googleapis.com`).
- There are no analytics, cookies, trackers, or third-party scripts. The font is bundled.
- Google receives the addresses you enter (including partial text while autocomplete is on), the trip times, and the map's centre point.
- Your API key, settings and usage counters are stored in your browser only. Clear the key field in settings when using a shared computer.
- The app never reads your device location.

## Tests

The tests run in a browser, with no install step. Open them through the local server, or directly from disk:

- `tests/index.html` covers the usage guard (windows, monthly cap, limits, downgrade, Pacific-time reset).
- `tests/planner.html` covers the route model, candidate generation, requests and billing split, ranking, local search, and partial results.
- `tests/autocomplete.html` covers typing rules, caching, place IDs, and limit handling.

The tests use a fake Google. They don't call the real APIs, so check your first real trips against the Cloud Console billing report.

## Project layout

```
index.html            the page
css/style.css         layout, themes, motion
js/config.js          billing types, modes, prices
js/quota.js           usage counters, limits, windows
js/google.js          Google API wrappers (all calls go through the guard)
js/geo.js             polylines, route timing, candidate points
js/planner.js         the planning algorithm
js/autocomplete.js    address suggestions
js/ui.js              form, map, results, settings
tests/                browser-run test pages
fonts/                Inter (SIL Open Font License)
```

## Limitations

- Transit results depend on Google's schedule data for the places and times you ask about. At night or in sparse areas, some drop-off points may have no transit route.
- The planner assumes the driver arrives when the traffic-aware estimate says. The exit buffer absorbs small delays, not large ones.
- Prices shown in the usage panel are first-tier estimates. The Cloud Console billing report is the official figure.
- v1 optimizes for earliest arrival only. It does not weigh walking, transfers, or cost, and it does not let the driver detour.

## Acknowledgements

- Routing, maps and place search by Google Maps Platform.
- The [Inter](https://rsms.me/inter/) typeface by Rasmus Andersson, licensed under the SIL Open Font License 1.1 (see `fonts/Inter-LICENSE.txt`).
