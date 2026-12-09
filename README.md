# SunShader

**Find your light.** SunShader is a web app for exploring sun and shadow on your balcony or property, and finding the best spots to plant.

Look up an address, place a balcony on the mapped building, and scrub through the day or season to see exactly where the sun falls. SunShader matches light conditions to plants so you know what will actually thrive in your space.

## Features

- **Location search** — find any address and load the surrounding buildings from OpenStreetMap data
- **Sun study** — animated sun position with day, month, and custom date scrubbing
- **Balcony & property plans** — place balconies on mapped buildings, adjust floor, direction, and dimensions
- **Plant guide** — recommendations matched to the light your space receives
- **Planting plan** — zone your property and see exposure at a glance

## Project layout

- `docs/` — the site (static HTML/CSS/ES modules, no build step required); also what GitHub Pages serves
- `tests/` — unit tests for the solar, plot, location, garden, and street models

## Running locally

Serve the `docs/` directory with any static file server:

```sh
npx serve docs
# or
python3 -m http.server -d docs 8000
```

Then open <http://localhost:8000>.

## Tests

```sh
node --test tests/
```

## Data & attribution

Building geometry comes from OpenStreetMap via Overpass and vector tiles; estimated heights are used where mapped heights are unavailable. Map data © OpenStreetMap contributors.
