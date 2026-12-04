import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conditionsFor, dateAt, plantCatalog, plantCategories, matchesPlant, plantingFit, recommendPlants, rect } from '../dist/model.mjs';
import { plantAtScreen } from '../dist/plot-view.mjs';
import { hasGardenRoom, preparePlot } from '../dist/plot-model.mjs';
import { readFile } from 'node:fs/promises';

const openLight = [480, 480, 480, 480, 480, 480, 480];
const options = (climate, date) => recommendPlants(openLight, climate, date, { garden: true, width: 10, depth: 10 }).filter(({ suitable }) => suitable);
const climateWith = (nights, highs, wet, annualLow = nights - 5) => ({
  annualLow, monthlyLows: Array(12).fill(nights),
  monthlyConditions: Array(12).fill({ daytime: highs, hotDay: highs + 3, showers: wet }),
});

test('the same sunny planting area has different suitable crops in cool, tropical and dry climates', () => {
  const date = dateAt(2026, 5, 21);
  const cool = options(climateWith(7, 17, .24, -23), date).map(({ id }) => id);
  const humid = options(climateWith(24, 31, .75), date).map(({ id }) => id);
  const dry = options(climateWith(22, 32, .03), date).map(({ id }) => id);
  assert.ok(cool.includes('peas') && cool.includes('kale'));
  assert.ok(!cool.includes('lemongrass'));
  assert.ok(humid.includes('lemongrass') && humid.includes('basil'));
  assert.ok(!humid.includes('peas'));
  assert.ok(dry.indexOf('aloe') < humid.indexOf('aloe'));
});

test('recommendations change across seasons, with no outdoor planting matches during freezing conditions', () => {
  const seasonal = climateWith(11, 21, .22, -18);
  seasonal.monthlyLows[11] = -12;
  seasonal.monthlyConditions[11] = { daytime: -3, hotDay: 0, showers: .2 };
  const summer = options(seasonal, dateAt(2026, 5, 21));
  const winter = options(seasonal, dateAt(2026, 11, 21));
  assert.ok(summer.length > 3);
  assert.deepEqual(winter, []);
  const south = climateWith(13, 23, .2);
  south.monthlyLows[6] = 2;
  south.monthlyConditions[6] = { daytime: 10, hotDay: 14, showers: .2 };
  assert.ok(options(south, dateAt(2026, 0, 15)).some(({ id }) => id === 'basil'));
  assert.ok(!options(south, dateAt(2026, 6, 15)).some(({ id }) => id === 'basil'));
});

test('the historical window takes the selected day into account across December and January', () => {
  const source = [0, 1, 2].flatMap(() => [
    ...Array.from({ length: 10 }, (_, i) => ({ month: 11, day: 22 + i, low: 2, high: 8, rain: 1 })),
    ...Array.from({ length: 22 }, (_, i) => ({ month: 0, day: 1 + i, low: -4, high: 2, rain: 5 })),
  ]);
  const weather = conditionsFor({ records: source, monthlyLows: Array(12).fill(10) }, dateAt(2026, 11, 27));
  assert.equal(weather.nights, -4);
  assert.equal(weather.daytime, 2);
  assert.ok(weather.showers > .6);
});

test('plant placement checks the full canopy and ignores a tree being moved', () => {
  const tree = { id: 'birch', kind: 'tree', x: 6, y: 6, width: 3, depth: 3, height: 5 };
  const house = { kind: 'house', points: rect(0, 3, 3, 7), height: 6 };
  const plot = preparePlot({ boundary: rect(0, 0, 15, 15), features: [tree, house] });
  assert.equal(hasGardenRoom(plot, 6, 6, 3), false);
  assert.equal(hasGardenRoom(plot, 6, 6, 3, 'birch'), true);
  assert.equal(hasGardenRoom(plot, 3.5, 6, 2), false);
  assert.equal(hasGardenRoom(plot, 14.5, 6, 2), false);
  assert.equal(hasGardenRoom(plot, 9, 6, 2), true);
});

test('plant hit targets follow the visible marker at different sizes and heights', () => {
  const flower = { id: 'flower', kind: 'plant', x: 2, y: 4, width: .15, depth: .15, height: 0, plantId: 'calendula' };
  const tree = { id: 'tree', kind: 'tree', x: 10, y: 10, width: 3, depth: 3, height: 8, plantId: 'birch' };
  const top = { top: true, scale: 4, project: (x, y) => [x * 4, y * 4] };
  const isometric = { top: false, scale: 4, project: (x, y, z) => [x * 4, y * 2.6 - z * 3] };
  assert.equal(plantAtScreen(top, [flower], [18, 19]), flower);
  assert.equal(plantAtScreen(top, [flower], [29, 19]), undefined);
  assert.equal(plantAtScreen(isometric, [flower, tree], [40, 13]), tree);
  assert.equal(plantAtScreen(isometric, [flower, tree], [19, 10]), flower);
});

test('all garden categories have viable entries and tree options use canopy spread and height', () => {
  assert.deepEqual(new Set(Object.values(plantCatalog).map(({ category }) => category)), new Set(Object.keys(plantCategories)));
  assert.equal(plantCatalog.apple.category, 'fruit');
  assert.equal(plantCatalog.apple.kind, 'tree');
  assert.ok(plantCatalog.birch.height > 4);
  assert.ok(plantCatalog.birch.spread > plantCatalog.calendula.pot * 4);
});

test('plant search matches common, plural and alternate names without needing a positive planting score', () => {
  for (const [query, id] of [
    ['tomatoes', 'tomato'], ['bell sweet', 'pepper'], ['courgettes', 'zucchini'],
    ['MOPHEAD', 'hydrangea'], ['BLÅBÄR', 'blueberry'], ['potatoes', 'potato'],
  ]) {
    assert.ok(matchesPlant(plantCatalog[id], query), query);
  }
  assert.ok(!matchesPlant(plantCatalog.potato, 'tomatoes'));
  assert.ok(!matchesPlant(plantCatalog.hydrangea, 'imaginary plant'));
});

test('planting fit responds to the selected date, local climate, sunlight and available space', () => {
  const summer = dateAt(2026, 6, 21), winter = dateAt(2026, 0, 21);
  const local = climateWith(13, 24, .24);
  local.monthlyLows[0] = -8;
  local.monthlyConditions[0] = { daytime: 0, hotDay: 3, showers: .24 };
  const fullSun = recommendPlants(openLight, local, summer, { garden: true, width: 10, depth: 10 }).find(({ id }) => id === 'cucumber');
  const frozen = recommendPlants(openLight, local, winter, { garden: true, width: 10, depth: 10 }).find(({ id }) => id === 'cucumber');
  const shade = recommendPlants([60, 60], local, summer, { garden: true, width: 10, depth: 10 }).find(({ id }) => id === 'cucumber');
  const missingWeather = recommendPlants(openLight, null, summer, { garden: true, width: 10, depth: 10 }).find(({ id }) => id === 'cucumber');
  assert.equal(plantingFit(fullSun, fullSun.options[0], true), 100);
  assert.equal(plantingFit(frozen, frozen.options[0], true), 0);
  assert.ok(plantingFit(shade, shade.options[0], true) < 30);
  assert.equal(plantingFit(fullSun, undefined, true), 0);
  assert.equal(plantingFit(fullSun, undefined, false), null);
  assert.equal(missingWeather.seasonFit, null);
});

test('the date controls precede the plot and balcony placement has no separate planting plan or traffic panel', async () => {
  const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('id="date"') < html.indexOf('id="property"'));
  assert.ok(html.indexOf('id="date-range"') < html.indexOf('id="property"'));
  for (const id of ['balcony-select', 'balcony-name', 'plot-add-balcony', 'balcony-delete', 'plant-search', 'plant-result-count']) {
    assert.ok(html.includes(`id="${id}"`), `Missing ${id} control`);
  }
  assert.ok(html.indexOf('id="property"') < html.indexOf('id="plot-balcony-editor"'));
  for (const id of ['plot-manual', 'plot-mapped', 'plot-adjust-boundary', 'plot-feature-place', 'plot-street-layer']) {
    assert.ok(html.includes(`id="${id}"`), `Missing ${id} control`);
  }
  assert.doesNotMatch(html, /id="(?:facade-map|balcony-study|street-canvas|streets)"/);
  assert.match(html, /id="start-state"/);
  assert.match(html, /id="site-study"[^>]*hidden/);
  assert.match(html, /id="plot-street-layer"/);
  assert.doesNotMatch(html, /Your planting plan|id="plan-grid"|Google Maps traffic|id="balcony-bed"|sample address/i);
});
