import {
  addDays, clamp, clockText, conditionsFor, dateAt, dateKey, defaultSpace, directions, lightClass, lightText,
  plantCatalog, receivesSun, recommendPlants, sampleSite, spaceGeometry, studyDay, sunPosition,
} from './model.mjs?v=garden-release';
import { enrichLocation, searchAddress } from './location.mjs?v=garden-release';
import { paintScene, paintSunChart } from './scene.mjs?v=garden-release';
import { mountPlot } from './plot.mjs?v=garden-release';
import { mountNeighborhood } from './neighborhood.mjs?v=garden-release';
import { mountBalcony } from './balcony.mjs?v=garden-release';
import { hasPlantPortrait, plantCutout, plantPortrait } from './plant-visual.mjs?v=garden-release';

const $ = (id) => document.getElementById(id);
const select = (query) => [...document.querySelectorAll(query)];
const now = new Date();
const state = {
  site: sampleSite, space: { ...defaultSpace }, date: dateAt(now.getFullYear(), 5, 21), minute: 840,
  period: 'month', preferredDay: 21, zoom: 1, top: false, placements: [], customDate: false, filter: 'all',
};
let geometry, daily, plants;
let timer = null, lookup = 0, pendingFrame = 0;
const chart = $('sun-chart');
const scene = $('scene');
const periodButtons = select('[data-period]');
const filterButtons = select('[data-filter]');
$('date').min = '1901-01-01';
$('date').max = '2099-12-31';

function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}
function icon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(namespace, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
function button(label, className, action, graphic) {
  const control = el('button', className, label);
  control.type = 'button';
  if (graphic) control.prepend(icon(graphic));
  control.addEventListener('click', action);
  return control;
}
const dateFormatter = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
function setRange(input, value) {
  input.value = value;
  input.style.setProperty('--progress', `${100 * (value - +input.min) / (+input.max - +input.min)}%`);
}
function duration(minutes) {
  const hours = Math.floor(minutes / 60), remaining = minutes % 60;
  return hours && remaining ? `${hours}h ${remaining}m` : hours ? `${hours}h` : `${remaining}m`;
}

function rangeConfig() {
  const year = state.date.getUTCFullYear();
  const first = dateAt(year, 0, 1);
  const maxDay = (dateAt(year + 1, 0, 1) - first) / 86400000 - 1;
  const currentDay = Math.round((state.date - first) / 86400000);
  const month = state.date.getUTCMonth();
  const anchors = [[0, 21], [3, 21], [6, 21], [9, 21]];
  const season = state.site.lat < 0 ? ['Summer', 'Autumn', 'Winter', 'Spring'] : ['Winter', 'Spring', 'Summer', 'Autumn'];
  const seasonIndex = Math.floor(((month + 1) % 12) / 3);
  if (state.period === 'season') return { max: 3, value: seasonIndex, ticks: season, apply: (i) => dateAt(year, ...anchors[i]) };
  if (state.period === 'month') return { max: 11, value: month, ticks: ['Jan', 'Apr', 'Jul', 'Oct', 'Dec'], apply: (i) => dateAt(year, i, Math.min(state.preferredDay, dateAt(year, i + 1, 0).getUTCDate())) };
  if (state.period === 'week') return { max: Math.floor(maxDay / 7), value: Math.floor(currentDay / 7), ticks: ['Week 1', '14', '27', '40', '53'], apply: (i) => addDays(first, Math.min(i * 7 + currentDay % 7, maxDay)) };
  return { max: maxDay, value: currentDay, ticks: ['Jan', 'Apr', 'Jul', 'Oct', 'Dec'], apply: (i) => addDays(first, i) };
}
function updateCalendar() {
  $('date').value = dateKey(state.date);
  const range = $('date-range');
  const config = rangeConfig();
  range.max = config.max;
  range.setAttribute('aria-label', `Choose ${state.period} of year`);
  range.setAttribute('aria-valuetext', dateFormatter.format(state.date));
  setRange(range, config.value);
  $('date-ticks').replaceChildren(...config.ticks.map((tick) => el('span', '', tick)));
  for (const control of periodButtons) control.setAttribute('aria-pressed', String(control.dataset.period === state.period));
}

function formatSite() {
  const { site, space } = state;
  $('site-title').textContent = site.sample ? 'Stockholm reference site' : site.name;
  const subtitle = [site.subtitle, site.sample ? '' : site.locator].filter(Boolean).join(' / ');
  $('site-subtitle').replaceChildren(document.createTextNode(subtitle));
  if (site.sample) $('site-subtitle').append(el('span', 'demo-tag', 'Sample site'));
  $('demo').hidden = site.sample;
  $('timezone').textContent = site.timezoneSource === 'fallback' ? 'UTC (local timezone unavailable)'
    : site.sample ? 'Stockholm local time' : site.timezone.replaceAll('_', ' ');
  $('orientation').textContent = `${directions[space.facing / 45]}-facing ${space.kind === 'window' ? 'window ledge' : space.kind}`;
  const host = geometry.host;
  const estimatedCount = site.buildings.filter(({ heightSource }) => heightSource === 'assumed height').length;
  const heightInfo = site.buildingProvider === 'OpenFreeMap' ? ', modeled heights' : estimatedCount ? `, ${estimatedCount} with assumed heights` : ''; 
  const source = site.sample ? 'Illustrative geometry. Clear-sky estimates.'
    : site.buildingsUnavailable ? 'Building service unavailable. Sun estimates exclude nearby obstructions.'
    : !site.buildings.length ? 'No nearby footprints found. Sun estimates exclude nearby obstructions.'
    : `${site.buildings.length} mapped footprints${heightInfo}. ${host ? `${host.assignment}.` : 'Space anchored at the pin.'}`;
  $('source-note').lastElementChild.textContent = source;
  $('map-detail').textContent = site.sample || site.buildings.length ? 'Building footprints & shadows' : 'Space and address pin';
  if (!site.sample) {
    $('edit').title = 'Refine the assumed direction, floor and size';
  } else {
    $('edit').removeAttribute('title');
  }
}
function calculateStudy() {
  geometry = spaceGeometry(state.site.buildings, state.space);
  daily = studyDay(state.date, state.site, state.space, geometry);
  plants = recommendPlants(daily.totals, state.site.climate, state.date, state.space);
  formatSite();
  updateCalendar();
  $('direct').textContent = duration(daily.totals[0]);
  $('light-tier').textContent = `${lightText[lightClass(daily.totals[0] / 60)]} at center`;
  $('sunrise').textContent = daily.sunrise == null ? daily.polar : clockText(daily.sunrise);
  $('sunset').textContent = daily.sunset == null ? daily.polar : clockText(daily.sunset);
  chart.setAttribute('aria-label', `Solar elevation on ${dateFormatter.format(state.date)}. Estimated direct light at the center: ${duration(daily.totals[0])}.`);
  renderPlants();
  balcony.update({ ...state, geometry, daily, plants });
  property.update({ ...state, daily });
  neighborhood.update(state.site);
  requestScene();
}

const markers = new Map();
function refreshScenePlants() {
  const ids = new Set(state.placements.map(({ key }) => key));
  for (const [key, marker] of markers) {
    if (ids.has(key)) continue;
    marker.remove();
    markers.delete(key);
  }
  for (const { key, plant } of state.placements) {
    if (markers.has(key)) continue;
    const marker = document.createElement('img');
    marker.className = 'map-plant-cutout';
    marker.src = plantCutout(plant);
    marker.alt = plantCatalog[plant].name;
    markers.set(key, marker);
    $('map-markers').append(marker);
  }
}
function renderScene() {
  pendingFrame = 0;
  const timestamp = daily.clock.instant(state.minute);
  const solar = timestamp == null ? null : sunPosition(timestamp, state.site.lat, state.site.lon);
  const time = clockText(state.minute);
  setRange($('time'), state.minute);
  $('time').setAttribute('aria-valuetext', time);
  $('time-label').textContent = time;
  const angle = solar && `${Math.round(solar.elevation)}° elev. / ${Math.round(solar.azimuth) % 360}° az.`;
  $('position').textContent = angle || 'Skipped by clock change';
  const direct = solar && receivesSun(geometry.center, geometry.height + .35, solar, state.site.buildings, geometry, state.space);
  const positionLabel = solar ? `${angle}, ${direct ? 'direct sun at the space' : 'space in shade'}` : 'Skipped local time';
  scene.setAttribute('aria-label', `${state.top ? 'Overhead' : 'Isometric'} site estimate at ${time}. ${positionLabel}.`);
  const rendering = paintScene(scene, { ...state, geometry, solar });
  if (rendering) {
    const { plantPoints, width, height, pixelsPerMeter } = rendering;
    const distance = pixelsPerMeter < 3 ? 20 : pixelsPerMeter > 13 ? 5 : 10;
    $('map-scale').textContent = `${distance} m`;
    $('map-scale').style.width = `${distance * pixelsPerMeter}px`;
    state.placements.forEach(({ key }, index) => {
      const marker = markers.get(key);
      if (!marker) return;
      const point = plantPoints[index];
      marker.hidden = !point || point[0] < 17 || point[0] > width - 18 || point[1] < 16 || point[1] > height - 19;
      if (marker.hidden) return;
      marker.style.left = `${point[0]}px`;
      marker.style.top = `${point[1]}px`;
    });
  }
  paintSunChart(chart, daily.path, state.minute, solar);
  property.time(state.minute, solar);
}
function requestScene() {
  if (!pendingFrame) pendingFrame = requestAnimationFrame(renderScene);
}

function renderPlants() {
  const active = document.activeElement?.dataset.add;
  for (const control of filterButtons) control.setAttribute('aria-pressed', String(control.dataset.filter === state.filter));
  const candidates = plants.filter((plant) => plant.suitable && (state.filter === 'all' || plant.type === state.filter));
  const { nights, daytime } = conditionsFor(state.site.climate, state.date);
  const temperature = (value) => `${Math.round(value)} °C`;
  const weather = [nights != null ? `cool nights ${temperature(nights)}` : '', daytime != null ? `typical days ${temperature(daytime)}` : ''].filter(Boolean).join(', ');
  const context = weather ? `${state.site.sample ? 'Sample climate' : 'Local temperature history'}: ${weather}.` : 'Temperature history is unavailable. Matches are based on modeled light and space.';
  $('plant-context').textContent = `${dateFormatter.format(state.date)}. ${context}`;
  $('plant-list').replaceChildren(...candidates.slice(0, 4).map((plant) => {
    const article = el('article', 'plant');
    const picture = el('div', `plant-pic${hasPlantPortrait(plant.id) ? '' : ' cutout'}`);
    const img = document.createElement('img');
    img.src = plantPortrait(plant.id);
    img.alt = '';
    img.loading = 'lazy';
    picture.append(img);
    const body = el('div', 'plant-body');
    body.append(el('h3', '', plant.name), el('p', 'plant-light', lightText[plant.type]));
    const bestSpot = plant.options[0];
    body.append(el('p', 'plant-copy', `${duration(Math.round(bestSpot.hours * 60))} of direct sun at a suitable spot. ${plant.note}`));
    const footer = el('div', 'plant-tail');
    if (plant.climateNote) footer.append(el('p', 'plant-light', plant.climateNote));
    const add = button('Place on balcony', 'outline', () => balcony.choose(plant.id), 'plus');
    add.dataset.add = plant.id;
    add.setAttribute('aria-label', `Place ${plant.name} on the balcony`);
    footer.append(add);
    body.append(footer);
    article.append(picture, body);
    return article;
  }));
  if (!candidates.length) $('plant-list').append(el('p', 'plant-empty', state.filter === 'all'
    ? 'No catalog plants match the outdoor conditions for this date. Try another study date to compare planting windows.'
    : 'No matches in this light group for the selected date and location.'));
  if (active) $('plant-list').querySelector(`[data-add="${active}"]`)?.focus({ preventScroll: true });
}

function setSearchStatus(message, invalid = false) {
  $('address-status').textContent = message;
  $('address-status').classList.toggle('error', invalid);
  $('address').setAttribute('aria-invalid', String(invalid));
}
function searchBusy(busy, label = 'Looking up…') {
  $('analyze').disabled = busy;
  $('analyze').textContent = busy ? label : 'Analyze location';
}
function changeSite(site) {
  stopTime();
  Object.assign(state, { site, space: { ...defaultSpace }, zoom: 1 });
  if (!site.sample && !state.customDate) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: site.timezone, day: 'numeric', month: 'numeric', year: 'numeric' })
      .formatToParts(new Date());
    const get = (type) => Number(parts.find((part) => part.type === type).value);
    state.date = dateAt(get('year'), get('month') - 1, get('day'));
    state.preferredDay = get('day');
  }
  calculateStudy();
}
async function loadSite(match, job) {
  $('matches').hidden = true;
  searchBusy(true, 'Loading site…');
  setSearchStatus('Retrieving building footprints and local weather data…');
  const site = await enrichLocation(match);
  if (job !== lookup) return;
  changeSite(site);
  searchBusy(false);
  setSearchStatus(site.buildingsUnavailable && !site.climate
    ? 'Location found. Building and temperature services are unavailable.'
    : 'Location loaded. Edit your space to set its facing direction, floor and dimensions.');
}

$('address-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('address');
  const query = input.value.trim();
  if (query.length < 3) {
    setSearchStatus('Enter a street address and city, or latitude and longitude.', true);
    return;
  }
  const job = ++lookup;
  $('matches').hidden = true;
  searchBusy(true);
  setSearchStatus('Searching for matching locations…');
  try {
    const matches = await searchAddress(query);
    if (job !== lookup) return;
    searchBusy(false);
    if (!matches.length) return setSearchStatus('No matches. Check the street number and city, or enter coordinates.', true);
    if (matches.length === 1) return await loadSite(matches[0], job);
    const matchList = $('matches');
    matchList.replaceChildren(...matches.map((match) => button(
      [match.name, match.subtitle].filter(Boolean).join(', '), '', () => {
        $('address').value = [match.name, match.subtitle].filter(Boolean).join(', ');
        void loadSite(match, job);
      },
    )));
    matchList.hidden = false;
    setSearchStatus('Choose the matching address below.');
    matchList.firstElementChild.focus();
  } catch (error) {
    if (job !== lookup) return;
    searchBusy(false);
    setSearchStatus(error instanceof RangeError ? error.message : 'The address service didn’t respond. Try again or enter latitude, longitude.', true);
  }
});
$('address').addEventListener('input', () => {
  lookup++;
  $('matches').hidden = true;
  searchBusy(false);
  setSearchStatus('Try an address or enter latitude, longitude.');
});
$('matches').addEventListener('keydown', (event) => {
  const { key } = event;
  if (key === 'Escape') {
    $('matches').hidden = true;
    $('address').focus();
  } else if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault();
    const direction = key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling';
    event.target[direction]?.focus();
  }
});
$('demo').addEventListener('click', () => {
  lookup++;
  searchBusy(false);
  $('matches').hidden = true;
  $('address').value = '';
  state.date = dateAt(now.getFullYear(), 5, 21);
  state.preferredDay = 21;
  state.customDate = false;
  state.minute = 840;
  changeSite(sampleSite);
  setSearchStatus('Sample site restored.');
});

function stopTime() {
  if (timer != null) clearInterval(timer);
  timer = null;
  const control = $('play');
  control.replaceChildren(icon('play'));
  control.setAttribute('aria-label', 'Play sun movement');
  control.title = 'Play sun movement';
  property.playing(false);
}
function toggleTime() {
  if (timer != null) return stopTime();
  const control = $('play');
  control.replaceChildren(icon('pause'));
  control.setAttribute('aria-label', 'Pause sun movement');
  control.title = 'Pause sun movement';
  property.playing(true);
  timer = setInterval(() => {
    state.minute = (state.minute + 10) % 1440;
    requestScene();
  }, 125);
}
$('play').addEventListener('click', toggleTime);
function changeTime(minute) {
  stopTime();
  state.minute = minute;
  requestScene();
}
$('time').addEventListener('input', (event) => changeTime(Number(event.target.value)));
$('date').addEventListener('change', (event) => {
  const input = event.target;
  if (!input.value || !input.validity.valid) {
    input.value = dateKey(state.date);
    return;
  }
  state.date = new Date(`${input.value}T00:00:00Z`);
  state.customDate = true;
  state.preferredDay = state.date.getUTCDate();
  calculateStudy();
});
$('date-range').addEventListener('input', (event) => {
  state.date = rangeConfig().apply(Number(event.target.value));
  state.customDate = true;
  if (state.period !== 'month') state.preferredDay = state.date.getUTCDate();
  calculateStudy();
});
for (const control of periodButtons) control.addEventListener('click', () => {
  state.period = control.dataset.period;
  state.preferredDay = state.date.getUTCDate();
  updateCalendar();
});
for (const control of filterButtons) control.addEventListener('click', () => {
  state.filter = control.dataset.filter;
  renderPlants();
});
for (const control of select('.nav-link')) control.addEventListener('click', () => {
  select('.nav-link').forEach((item) => item.classList.toggle('current', item === control));
});
for (const [id, factor] of [['zoom-in', 1.24], ['zoom-out', 1 / 1.24]]) {
  $(id).addEventListener('click', () => {
    state.zoom = clamp(state.zoom * factor, .56, 2.75);
    requestScene();
  });
}
$('view').addEventListener('click', () => {
  state.top = !state.top;
  $('map').dataset.view = state.top ? 'top' : 'iso';
  const label = state.top ? 'Switch to isometric view' : 'Switch to overhead view';
  $('view').title = label;
  $('view').setAttribute('aria-label', label);
  requestScene();
});
const fields = { facing: 'facing', floor: 'floor', width: 'space-width', depth: 'space-depth', kind: 'kind', cover: 'cover' };
$('edit').addEventListener('click', () => {
  for (const [key, id] of Object.entries(fields)) $(id).value = key === 'cover' ? Number(state.space[key]) : state.space[key];
  $('space-dialog').showModal();
});
$('space-form').addEventListener('submit', () => {
  state.space = Object.fromEntries(Object.entries(fields).map(([key, id]) => [key, key === 'kind' ? $(id).value : key === 'cover' ? $(id).value === '1' : Number($(id).value)]));
  calculateStudy();
});
$('about').addEventListener('click', () => $('about-dialog').showModal());
for (const control of select('[data-close]')) control.addEventListener('click', () => control.closest('dialog').close());
document.addEventListener('visibilitychange', () => { if (document.hidden && timer) stopTime(); });
const resize = new ResizeObserver(requestScene);
resize.observe(scene);
resize.observe(chart);
const neighborhood = mountNeighborhood();
const balcony = mountBalcony({ onChange(placements) {
  state.placements = placements;
  refreshScenePlants();
  requestScene();
} });
const property = mountPlot({
  changeDate(date) {
    state.date = date;
    state.customDate = true;
    state.preferredDay = date.getUTCDate();
    calculateStudy();
  },
  changeTime,
  toggleTime,
});
calculateStudy();
