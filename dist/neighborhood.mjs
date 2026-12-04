import { nearbyStreetNames, siteStreets, streetStyles } from './streets.mjs';
import { paintStreetContext } from './street-view.mjs';

const $ = (id) => document.getElementById(id);
const meters = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

export function mountNeighborhood() {
  const canvas = $('street-canvas');
  const list = $('street-list');
  let site, streets = [], named = [], selected = null;

  function draw() {
    if (site) paintStreetContext(canvas, { site, streets, selected: selected?.name });
  }
  function renderSelected() {
    for (const control of list.querySelectorAll('button')) control.setAttribute('aria-pressed', String(control.dataset.street === selected?.name));
    draw();
  }
  function updateStreets() {
    const source = $('street-source');
    list.replaceChildren();
    if (site.sample) {
      $('street-address').textContent = 'Reference plot';
      source.textContent = 'Illustrative access streets and footpaths.';
    } else {
      $('street-address').textContent = site.street ?? (named[0]?.name || site.name);
      source.textContent = site.streetsUnavailable ? 'Street data is temporarily unavailable.'
        : site.streetsPartial ? 'Partial street coverage from OpenStreetMap.'
        : named.length ? 'Street names and centerlines from OpenStreetMap.'
        : streets.length ? 'Mapped streets are present without names in this area.' : 'No mapped street centerlines were found nearby.';
    }
    canvas.setAttribute('aria-label', site.sample ? 'Illustrative plan of streets near the reference plot'
      : `Street context for ${site.name}. ${named.length} named streets nearby.`);
    const addressStreet = named.find(({ name }) => name === site.street);
    const nearby = addressStreet ? [addressStreet, ...named.filter((street) => street !== addressStreet)] : named;
    for (const street of nearby.slice(0, 5)) {
      const button = document.createElement('button');
      const title = document.createElement('strong');
      const kind = document.createElement('span');
      const distance = document.createElement('span');
      button.type = 'button';
      button.dataset.street = street.name;
      title.textContent = street.name;
      kind.textContent = streetStyles[street.kind].label;
      distance.className = 'street-distance';
      distance.textContent = site.sample ? 'Sample' : `${meters.format(street.distance)} m`;
      button.append(title, kind, distance);
      button.addEventListener('click', () => {
        selected = selected?.name === street.name ? null : street;
        renderSelected();
      });
      list.append(button);
    }
    $('street-distance-note').hidden = site.sample || !named.length;
    renderSelected();
  }
  new ResizeObserver(draw).observe(canvas);
  return {
    update(next) {
      if (site === next) return;
      site = next;
      streets = siteStreets(site);
      named = nearbyStreetNames(streets, site.sample ? [25, 16] : [0, 0]);
      selected = null;
      updateStreets();
    },
  };
}
