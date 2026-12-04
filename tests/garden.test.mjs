import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conditionsFor, dateAt, defaultSpace, recommendPlants, sampleSite } from '../dist/model.mjs';
import { fitsPot } from '../dist/balcony.mjs';
import { readFile } from 'node:fs/promises';

const openLight = [480, 480, 480, 480, 480, 480, 480];
const options = (climate, date) => recommendPlants(openLight, climate, date, defaultSpace).filter(({ suitable }) => suitable);
const climateWith = (nights, highs, wet, annualLow = nights - 5) => ({
  annualLow, monthlyLows: Array(12).fill(nights),
  monthlyConditions: Array(12).fill({ daytime: highs, hotDay: highs + 3, showers: wet }),
});

test('the same sunny balcony has different suitable crops in cool, tropical and dry climates', () => {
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

test('recommendations change across seasons, with no outdoor matches in the frozen reference winter', () => {
  const summer = options(sampleSite.climate, dateAt(2026, 5, 21));
  const winter = options(sampleSite.climate, dateAt(2026, 11, 21));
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

test('balcony placement uses continuous metric distance and lets an existing pot move itself', () => {
  const existing = [{ key: 'pot', plant: 'basil', x: .307, y: .362 }];
  const near = { x: .320, y: .364 };
  assert.equal(fitsPot(near, .24, defaultSpace, existing), false);
  assert.equal(fitsPot(near, .24, defaultSpace, existing, 'pot'), true);
  assert.equal(fitsPot({ x: .73, y: .42 }, .24, defaultSpace, existing), true);
  assert.equal(fitsPot(near, .5, { width: .3, depth: 2 }, []), false);
});

test('the date controls precede the plot and balcony placement has no separate planting plan or traffic panel', async () => {
  const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('id="date"') < html.indexOf('id="property"'));
  assert.ok(html.indexOf('id="date-range"') < html.indexOf('id="property"'));
  assert.match(html, /id="balcony-bed"/);
  assert.match(html, /id="plot-street-layer"/);
  assert.doesNotMatch(html, /Your planting plan|id="plan-grid"|Google Maps traffic/i);
});
