import {
  addDays, balconyFootprint, clamp, clockText, conditionsFor, dateAt, dateKey, defaultSpace, lightClass,
  lightText, recommendPlants, spaceGeometry, studyDay, sunPosition,
} from './model.mjs?v=boundary';
import { enrichLocation, searchAddress } from './location.mjs?v=boundary';
import { paintScene, paintSunChart } from './scene.mjs?v=facade';
import { mountPlot } from './plot.mjs?v=boundary';
import { mountNeighborhood } from './neighborhood.mjs?v=facade';
import { facadeDirection, mountBalcony } from './balcony.mjs?v=facade';
import { hasPlantPortrait, plantPortrait } from './plant-visual.mjs?v=facade';
import { boundsOf, hasGardenRoom } from './plot-model.mjs?v=boundary';

const $ = (id) => document.getElementById(id);
const select = (query) => [...document.querySelectorAll(query)];
const now = new Date();
const state = {
  site: null, models: [], buildingId: null, placement: null, space: { ...defaultSpace },
  date: dateAt(now.getFullYear(), now.getMonth(), now.getDate()), minute: 840,
  period: 'month', preferredDay: now.getDate(), zoom: 1, top: false, customDate: false, filter: 'all',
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
  $('show-balcony').lastChild.textContent = state.placement ? ' Edit balcony position' : ' Place balcony';
  $('source-note').lastElementChild.textContent = geometry
    ? `${geometry.host.label}. Clear-sky estimates use modeled building heights and 3 m per floor.` : '';
  $('map-detail').textContent = 'Building footprints & shadows';
  $('orientation').textContent = geometry ? `${facadeDirection(geometry.facade)}-facing balcony · Floor ${state.space.floor}` : '';
}
function candidates() {
  return state.models.filter(({ canHaveBalcony }) => canHaveBalcony);
}
function modeledSite() {
  return { ...state.site, buildings: state.models.map((building) => ({ ...building, host: building.id === state.buildingId })) };
}
function calculateStudy() {
  if (!state.site) return;
  geometry = spaceGeometry(state.models, state.space, state.placement);
  daily = studyDay(state.date, modeledSite(), state.space, geometry);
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
  balcony.update({ ...state, buildings: candidates() });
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
  const rendering = paintScene(scene, { ...state, site: modeledSite(), geometry, solar });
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
  for (const control of filterButtons) control.setAttribute('aria-pressed', String(control.dataset.filter === state.filter));
  const { nights, daytime } = conditionsFor(state.site.climate, state.date);
  const temperature = (value) => `${Math.round(value)} °C`;
  const weather = [nights != null ? `cool nights ${temperature(nights)}` : '', daytime != null ? `typical days ${temperature(daytime)}` : ''].filter(Boolean).join(', ');
  const context = weather ? `Local temperature history: ${weather}.` : 'Temperature history is unavailable.';
  $('plant-context').textContent = `${dateFormatter.format(state.date)}. ${context}`;
  if (!garden?.exposure && state.filter === 'all') {
    $('plant-list').replaceChildren(el('p', 'plant-empty', 'Calculating garden sunlight…'));
    return;
  }
  const cells = garden?.exposure?.cells ?? [];
  const bounds = garden?.plot.bounds;
  const plants = recommendPlants([0, ...cells.map(({ minutes }) => minutes)], state.site.climate, state.date, {
    width: bounds ? bounds.maxX - bounds.minX : 0, depth: bounds ? bounds.maxY - bounds.minY : 0, garden: true,
  });
  const candidates = plants.flatMap((plant) => {
    const categoryMatches = plant.category === state.filter || state.filter === 'tree' && plant.kind === 'tree';
    if (state.filter === 'all' ? !plant.suitable : !categoryMatches) return [];
    const spot = plant.options.find(({ index, penalty }) => penalty <= .25
      && hasGardenRoom(garden.plot, cells[index].x, cells[index].y, plant.spread ?? plant.pot));
    if (state.filter === 'all' && !spot) return [];
    return [{ plant, spot }];
  });
  const chosen = state.filter === 'all' ? candidates.slice(0, 6) : candidates;
  $('plant-list').replaceChildren(...chosen.map(({ plant, spot }) => {
    const article = el('article', 'plant');
    const picture = el('div', `plant-pic${hasPlantPortrait(plant.id) ? '' : ' cutout'}`);
    const img = document.createElement('img');
    img.src = plantPortrait(plant.id);
    img.alt = '';
    img.loading = 'lazy';
    picture.append(img);
    const body = el('div', 'plant-body');
    body.append(el('h3', '', plant.name), el('p', 'plant-light', lightText[plant.type]));
    const light = spot ? `${duration(Math.round(spot.hours * 60))} of direct sun at a suitable spot.`
      : garden?.exposure ? 'No matching spot found on the current plot.' : 'Sunlight analysis pending.';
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
  if (!chosen.length) $('plant-list').append(el('p', 'plant-empty',
    'No catalog plants match the light and local conditions for this date. Browse a category or change the study date.'));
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
function balconyKey() {
  return `sunshader.balcony.v1.${state.site.lat.toFixed(5)},${state.site.lon.toFixed(5)}`;
}
const footprintSignature = (building) => JSON.stringify([building.polygon, building.holes]);
function rememberBalcony() {
  const building = candidates().find(({ id }) => id === state.buildingId);
  try {
    localStorage.setItem(balconyKey(), JSON.stringify({ space: state.space, buildingId: state.buildingId,
      placement: state.placement, footprint: building ? footprintSignature(building) : null }));
  } catch { /* The balcony remains available during the current visit. */ }
}
function restoreBalcony() {
  try {
    const saved = JSON.parse(localStorage.getItem(balconyKey()));
    const building = candidates().find(({ id }) => id === saved?.buildingId);
    const space = saved?.space;
    if (!building || !space || !Number.isFinite(space.width) || space.width < .6 || space.width > 30
      || !Number.isFinite(space.depth) || space.depth < .4 || space.depth > 12
      || space.floor !== null && (!Number.isInteger(space.floor) || space.floor < 0 || space.floor > 90)) return;
    state.space = { floor: space.floor, width: space.width, depth: space.depth, cover: Boolean(space.cover) };
    state.buildingId = building.id;
    if (saved.footprint === footprintSignature(building) && balconyFootprint(building, state.space, saved.placement)) state.placement = saved.placement;
  } catch { /* An unsaved balcony starts with no placement. */ }
}
function changeSite(site) {
  stopTime();
  Object.assign(state, { site, models: [], buildingId: null, placement: null, space: { ...defaultSpace }, zoom: 1, filter: 'all' });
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
  property.update({ ...state, daily: studyDay(state.date, site, state.space, null) });
  state.models = property.buildings();
  state.buildingId = (candidates().find(({ host }) => host) ?? candidates()[0])?.id ?? null;
  restoreBalcony();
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
    state.buildingId = id;
    state.placement = null;
    rememberBalcony();
    calculateStudy();
  },
  place(placement) {
    state.placement = placement;
    rememberBalcony();
    calculateStudy();
  },
  resize(key, value) {
    state.space[key] = value;
    const building = candidates().find(({ id }) => id === state.buildingId);
    if (state.placement && !balconyFootprint(building, state.space, state.placement)) state.placement = null;
    rememberBalcony();
    calculateStudy();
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
    const old = state.models.find(({ id }) => id === state.buildingId);
    state.models = models;
    const eligible = candidates();
    const building = eligible.find(({ id }) => id === state.buildingId);
    if (!building) {
      state.buildingId = (eligible.find(({ host }) => host) ?? eligible[0])?.id ?? null;
      state.placement = null;
    } else if (old && footprintSignature(old) !== footprintSignature(building)) state.placement = null;
    rememberBalcony();
    calculateStudy();
  },
});
