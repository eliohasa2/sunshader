import {
  addDays, balconyFootprint, clamp, clockText, conditionsFor, dateAt, dateKey, defaultSpace, lightClass,
  lightText, matchesPlant, plantingFit, recommendPlants, spaceGeometry, studyDay, sunPosition,
} from './model.mjs?v=seasons';
import { enrichLocation, searchAddress } from './location.mjs?v=boundary';
import { paintScene, paintSunChart } from './scene.mjs?v=facade';
import { mountPlot } from './plot.mjs?v=seasons';
import { mountNeighborhood } from './neighborhood.mjs?v=facade';
import { facadeDirection, mountBalcony } from './balcony.mjs?v=seasons';
import { footprintSignature, newBalcony, restoreBalconies } from './balcony-model.mjs?v=seasons';
import { hasPlantPortrait, plantPortrait } from './plant-visual.mjs?v=seasons';
import { boundsOf, hasGardenRoom } from './plot-model.mjs?v=seasons';

const $ = (id) => document.getElementById(id);
const select = (query) => [...document.querySelectorAll(query)];
const now = new Date();
const state = {
  site: null, models: [], balconies: [], balconyId: null,
  date: dateAt(now.getFullYear(), now.getMonth(), now.getDate()), minute: 840,
  period: 'month', preferredDay: now.getDate(), zoom: 1, top: false, customDate: false, filter: 'all', query: '',
};
let geometry, daily, garden;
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
  const { site } = state;
  $('site-title').textContent = site.name;
  $('site-subtitle').textContent = [site.subtitle, site.locator].filter(Boolean).join(' / ');
  $('timezone').textContent = site.timezoneSource === 'fallback' ? 'UTC (local timezone unavailable)' : site.timezone.replaceAll('_', ' ');
  $('show-balcony').lastChild.textContent = state.balconies.some(({ placement }) => placement) ? ' Manage balconies' : ' Place balcony';
  $('source-note').lastElementChild.textContent = geometry
    ? `${geometry.host.label}. Clear-sky estimates use modeled building heights and 3 m per floor.` : '';
  $('map-detail').textContent = 'Building footprints & shadows';
  $('orientation').textContent = geometry ? `${activeBalcony().name} · ${facadeDirection(geometry.facade)}-facing · Floor ${activeBalcony().space.floor}` : '';
}
function candidates() {
  return state.models.filter(({ canHaveBalcony }) => canHaveBalcony);
}
function activeBalcony() {
  return state.balconies.find(({ id }) => id === state.balconyId);
}
function modeledSite() {
  const { buildingId } = activeBalcony();
  return { ...state.site, buildings: state.models.map((building) => ({ ...building, host: building.id === buildingId })) };
}
function renderBalconySelector() {
  const control = $('balcony-select');
  control.replaceChildren(...state.balconies.map(({ id, name, placement, space }) => {
    const status = !placement ? ' · Unplaced' : space.floor == null ? ' · Floor needed' : ` · Floor ${space.floor}`;
    return new Option(name + status, id);
  }));
  control.value = state.balconyId;
  $('balcony-name').value = activeBalcony().name;
  $('balcony-delete').hidden = state.balconies.length < 2;
}
function calculateStudy() {
  if (!state.site) return;
  const selected = activeBalcony();
  geometry = spaceGeometry(state.models, selected.space, selected.placement);
  daily = studyDay(state.date, modeledSite(), selected.space, geometry);
  renderBalconySelector();
  formatSite();
  updateCalendar();
  $('balcony-study').hidden = !geometry;
  if (geometry) {
    $('direct').textContent = duration(daily.totals[0]);
    $('light-tier').textContent = `${lightText[lightClass(daily.totals[0] / 60)]} at the balcony center`;
    $('sunrise').textContent = daily.sunrise == null ? daily.polar : clockText(daily.sunrise);
    $('sunset').textContent = daily.sunset == null ? daily.polar : clockText(daily.sunset);
    chart.setAttribute('aria-label', `Solar elevation on ${dateFormatter.format(state.date)}. Estimated direct light at the balcony center: ${duration(daily.totals[0])}.`);
  }
  property.update({ ...state, daily });
  balcony.update({ site: state.site, selected, balconies: state.balconies, buildings: candidates() });
  neighborhood.update(state.site);
  requestScene();
}

function renderScene() {
  pendingFrame = 0;
  if (!daily || !state.site) return;
  const timestamp = daily.clock.instant(state.minute);
  const solar = timestamp == null ? null : sunPosition(timestamp, state.site.lat, state.site.lon);
  property.time(state.minute, solar);
  if (!geometry) return;
  const time = clockText(state.minute);
  setRange($('time'), state.minute);
  $('time').setAttribute('aria-valuetext', time);
  $('time-label').textContent = time;
  const angle = solar && `${Math.round(solar.elevation)}° elev. / ${Math.round(solar.azimuth) % 360}° az.`;
  $('position').textContent = angle || 'Skipped by clock change';
  scene.setAttribute('aria-label', `Selected balcony in the ${state.top ? 'overhead' : 'isometric'} site estimate at ${time}. ${angle || 'Skipped local time'}.`);
  const rendering = paintScene(scene, { ...state, site: modeledSite(), space: activeBalcony().space, geometry, solar });
  if (rendering) {
    const { pixelsPerMeter } = rendering;
    const distance = pixelsPerMeter < 3 ? 20 : pixelsPerMeter > 13 ? 5 : 10;
    $('map-scale').textContent = `${distance} m`;
    $('map-scale').style.width = `${distance * pixelsPerMeter}px`;
  }
  paintSunChart(chart, daily.path, state.minute, solar);
}
function requestScene() {
  if (!pendingFrame) pendingFrame = requestAnimationFrame(renderScene);
}

function renderPlants() {
  if (!state.site) return;
  const searching = Boolean(state.query);
  for (const control of filterButtons) {
    control.setAttribute('aria-pressed', String(control.dataset.filter === state.filter));
    if (control.dataset.filter === 'all') control.textContent = searching ? 'All results' : 'Best matches';
  }
  const { nights, daytime } = conditionsFor(state.site.climate, state.date);
  const temperature = (value) => `${Math.round(value)} °C`;
  const weather = [nights != null ? `cool nights ${temperature(nights)}` : '', daytime != null ? `typical days ${temperature(daytime)}` : ''].filter(Boolean).join(', ');
  const context = weather ? `Local temperature history: ${weather}.` : 'Temperature history is unavailable.';
  $('plant-context').textContent = `${dateFormatter.format(state.date)}. ${context}`;
  const bestOnly = !searching && state.filter === 'all';
  const exposureReady = Boolean(garden?.exposure);
  if (!exposureReady && bestOnly) {
    $('plant-list').replaceChildren(el('p', 'plant-empty', 'Calculating garden sunlight…'));
    $('plant-result-count').textContent = '';
    return;
  }
  const cells = garden?.exposure?.cells ?? [];
  const bounds = garden?.plot.bounds;
  const plants = garden?.plants ?? recommendPlants([0, ...cells.map(({ minutes }) => minutes)], state.site.climate, state.date, {
    width: bounds ? bounds.maxX - bounds.minX : 0, depth: bounds ? bounds.maxY - bounds.minY : 0, garden: true,
  });
  if (garden) garden.plants = plants;
  const results = plants.flatMap((plant) => {
    const categoryMatches = state.filter === 'all' || plant.category === state.filter || state.filter === 'tree' && plant.kind === 'tree';
    if (!categoryMatches || !matchesPlant(plant, state.query) || bestOnly && !plant.suitable) return [];
    const spot = plant.options.find(({ index }) => hasGardenRoom(garden.plot, cells[index].x, cells[index].y, plant.spread ?? plant.pot));
    if (bestOnly && (!spot || spot.penalty > .25)) return [];
    return [{ plant, spot, score: plantingFit(plant, spot, exposureReady) }];
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const chosen = bestOnly ? results.slice(0, 6) : results;
  $('plant-result-count').textContent = searching ? `${chosen.length} plant ${chosen.length === 1 ? 'result' : 'results'}` : '';
  $('plant-list').replaceChildren(...chosen.map(({ plant, spot, score }) => {
    const article = el('article', 'plant');
    const picture = el('div', `plant-pic${hasPlantPortrait(plant.id) ? '' : ' cutout'}`);
    const img = document.createElement('img');
    img.src = plantPortrait(plant.id);
    img.alt = '';
    img.loading = 'lazy';
    picture.append(img);
    const body = el('div', 'plant-body');
    body.append(el('h3', '', plant.name), el('p', 'plant-light', lightText[plant.type]));
    if (score !== null) {
      const label = plant.seasonFit == null && spot ? 'light fit' : 'planting fit';
      const metric = el('p', 'plant-fit', `${score}% ${label}`);
      const meter = document.createElement('meter');
      meter.min = 0; meter.max = 100; meter.value = score;
      meter.low = 45; meter.high = 70; meter.optimum = 100;
      meter.setAttribute('aria-hidden', 'true');
      metric.append(meter);
      body.append(metric);
    } else body.append(el('p', 'plant-fit-note', 'Calculating planting fit…'));
    const light = spot ? `${duration(Math.round(spot.hours * 60))} of direct sun at the best available spot.`
      : exposureReady ? 'No open spot has enough planting space.' : 'Sunlight analysis pending.';
    body.append(el('p', 'plant-copy', `${light} ${plant.note}`));
    const footer = el('div', 'plant-tail');
    if (plant.spread) footer.append(el('p', 'plant-light', `Modeled mature spread ${plant.spread} m`));
    if (plant.climateNote) footer.append(el('p', 'plant-light', plant.climateNote));
    const add = button('Place on property', 'outline', () => property.beginPlant(plant), 'plus');
    add.setAttribute('aria-label', `Place ${plant.name} on the property`);
    footer.append(add);
    body.append(footer);
    article.append(picture, body);
    return article;
  }));
  if (!chosen.length) $('plant-list').append(el('p', 'plant-empty', searching
    ? `No catalog results for “${state.query}”. Try a common name or select All results.`
    : 'No catalog plants match the light and local conditions for this date. Search the catalog, browse a category, or change the study date.'));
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
function balconyKey(version) {
  return `sunshader.balcony.${version}.${state.site.lat.toFixed(5)},${state.site.lon.toFixed(5)}`;
}
function rememberBalconies() {
  try {
    localStorage.setItem(balconyKey('v2'), JSON.stringify({ balconies: state.balconies, balconyId: state.balconyId }));
  } catch { /* Changes remain available for the current visit. */ }
}
function loadBalconies() {
  let saved, legacy;
  try {
    saved = JSON.parse(localStorage.getItem(balconyKey('v2')));
    if (!saved) legacy = JSON.parse(localStorage.getItem(balconyKey('v1')));
  } catch { /* A missing record starts with an empty balcony. */ }
  Object.assign(state, restoreBalconies(saved, legacy, candidates()));
}
function balconyChanged() {
  rememberBalconies();
  calculateStudy();
}
$('balcony-select').addEventListener('change', (event) => {
  if (!state.balconies.some(({ id }) => id === event.target.value)) return;
  state.balconyId = event.target.value;
  balconyChanged();
});
$('balcony-add').addEventListener('click', () => {
  const record = newBalcony(candidates(), state.balconies);
  state.balconies.push(record);
  state.balconyId = record.id;
  balconyChanged();
  $('balcony-name').focus();
  $('balcony-name').select();
});
$('balcony-name').addEventListener('change', (event) => {
  const name = event.target.value.trim();
  if (name) activeBalcony().name = name;
  balconyChanged();
});
$('balcony-delete').addEventListener('click', () => {
  if (state.balconies.length < 2) return;
  const index = state.balconies.findIndex(({ id }) => id === state.balconyId);
  state.balconies.splice(index, 1);
  state.balconyId = state.balconies[Math.min(index, state.balconies.length - 1)].id;
  balconyChanged();
  $('balcony-select').focus();
});
function changeSite(site) {
  stopTime();
  Object.assign(state, { site, models: [], balconies: [], balconyId: null, zoom: 1, filter: 'all', query: '' });
  $('plant-search').value = '';
  garden = null;
  if (!state.customDate) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: site.timezone, day: 'numeric', month: 'numeric', year: 'numeric' })
      .formatToParts(new Date());
    const get = (type) => Number(parts.find((part) => part.type === type).value);
    state.date = dateAt(get('year'), get('month') - 1, get('day'));
    state.preferredDay = get('day');
  }
  $('start-state').hidden = true;
  $('site-study').hidden = false;
  $('plants').hidden = false;
  property.update({ ...state, daily: studyDay(state.date, site, defaultSpace, null) });
  state.models = property.buildings();
  loadBalconies();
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
    : 'Location loaded. Place your balcony on the building or explore the property plan.');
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
$('plant-search').addEventListener('input', (event) => {
  const query = event.target.value.trim();
  if (!state.query || !query) state.filter = 'all';
  state.query = query;
  renderPlants();
});
for (const control of filterButtons) control.addEventListener('click', () => {
  state.filter = control.dataset.filter;
  renderPlants();
});
for (const control of select('.nav-link')) control.addEventListener('click', (event) => {
  if (!state.site && control.hasAttribute('data-site-link')) { event.preventDefault(); $('address').focus(); return; }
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
$('about').addEventListener('click', () => $('about-dialog').showModal());
for (const control of select('[data-close]')) control.addEventListener('click', () => control.closest('dialog').close());
document.addEventListener('visibilitychange', () => { if (document.hidden && timer) stopTime(); });
const resize = new ResizeObserver(requestScene);
resize.observe(scene);
resize.observe(chart);
const neighborhood = mountNeighborhood();
const balcony = mountBalcony({
  chooseBuilding(id) {
    const building = candidates().find((item) => item.id === id);
    if (!building) return;
    Object.assign(activeBalcony(), { buildingId: id, footprint: footprintSignature(building), placement: null });
    balconyChanged();
  },
  place(placement) {
    activeBalcony().placement = placement;
    balconyChanged();
  },
  resize(key, value) {
    const record = activeBalcony();
    record.space[key] = value;
    const building = candidates().find(({ id }) => id === record.buildingId);
    if (record.placement && !balconyFootprint(building, record.space, record.placement)) record.placement = null;
    balconyChanged();
  },
});
const property = mountPlot({
  changeDate(date) {
    state.date = date;
    state.customDate = true;
    state.preferredDay = date.getUTCDate();
    calculateStudy();
  },
  changeTime,
  toggleTime,
  onExposure(exposure, plot) {
    garden = { exposure, plot };
    renderPlants();
  },
  onBuildings(models) {
    state.models = models;
    Object.assign(state, restoreBalconies(state, null, candidates()));
    balconyChanged();
  },
});
