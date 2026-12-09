import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays, bearingVector, clockText, dateAt, dateKey, dayClock, defaultSpace, distanceToPolygon,
  buildingFacades, nearestFacade, pointInBuilding, pointInPolygon, receivesSun, rect, spaceGeometry, studyDay, sunPosition,
} from '../docs/model.mjs';
import {
  areaOf, boundsOf, calculateExposure, centerOf, exposureBand, geometryOf, initialPlot, litAt,
  outlineIssue, preparePlot, rayFor, restorePlot, sampleInterval, zoneCells,
} from '../docs/plot-model.mjs';

const juneSolstice = dateAt(2026, 5, 21);
const decemberSolstice = dateAt(2026, 11, 21);
const minuteMillis = 60_000;

function near(actual, expected, tolerance) {
  assert.ok(Number.isFinite(actual), `Expected a finite value, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`);
}

function study(date, site = stockholm, space = balconySpace, placement = southPlacement) {
  return studyDay(date, site, space, spaceGeometry(site.buildings, space, placement));
}

function footprint(x, y, width, depth, height, attributes = {}) {
  const polygon = rect(x, y, width, depth);
  return { kind: 'house', points: polygon, polygon, height, ...attributes };
}

const openStockholm = { lat: 59.3293, lon: 18.0686, timezone: 'Europe/Stockholm', buildings: [] };
const hostBuilding = footprint(-4, -3, 8, 6, 9, { id: 'house', host: true });
const stockholm = { ...openStockholm, buildings: [hostBuilding] };
const balconySpace = { ...defaultSpace, floor: 3 };
const southPlacement = { buildingId: hostBuilding.id, facadeId: '0:2', offset: .5 };
const ground = rect(-10, -10, 20, 20);

function onGround(features, east, south, azimuth, elevation, height) {
  return litAt(preparePlot({ boundary: ground, features }), east, south, rayFor({ azimuth, elevation }), height);
}

test('matches the published NREL solar-position example within a reasonable model tolerance', () => {
  // Reda and Andreas, NREL/TP-560-34302, table A5.1. The reference elevation includes refraction.
  // https://docs.nlr.gov/docs/fy08osti/34302.pdf#page=37
  const position = sunPosition(Date.UTC(2003, 9, 17, 19, 30, 30), 39.742476, -105.1786);
  near(position.azimuth, 194.34024, .035);
  near(position.elevation, 90 - 50.11162, .035);
});

test('uses compass bearings and longitude signs consistently', () => {
  const [northEast, northSouth] = bearingVector(0);
  const [eastEast, eastSouth] = bearingVector(90);
  near(northEast, 0, 1e-12);
  near(northSouth, -1, 1e-12);
  near(eastEast, 1, 1e-12);
  near(eastSouth, 0, 1e-12);

  const instant = Date.UTC(2026, 2, 20, 12);
  const morning = sunPosition(instant, 45, -60);
  const afternoon = sunPosition(instant, 45, 60);
  assert.ok(morning.azimuth > 90 && morning.azimuth < 150);
  assert.ok(afternoon.azimuth > 210 && afternoon.azimuth < 270);
  near(morning.elevation, afternoon.elevation, 3);
});

test('keeps date increments and clock formatting stable across leap days and midnight', () => {
  const february = dateAt(2024, 1, 28);
  assert.equal(dateKey(addDays(february, 1)), '2024-02-29');
  assert.equal(dateKey(addDays(february, 2)), '2024-03-01');
  assert.equal(dateKey(addDays(dateAt(2025, 1, 28), 1)), '2025-03-01');
  assert.equal(clockText(-1), '23:59');
  assert.equal(clockText(1440), '00:00');
  assert.equal(clockText(605), '10:05');
});

test('resolves fractional fixed offsets and the international date line', () => {
  const kathmandu = dayClock(juneSolstice, 'Asia/Kathmandu');
  assert.equal(new Date(kathmandu.instant(0)).toISOString(), '2026-06-20T18:15:00.000Z');
  const morning = kathmandu.instant(8 * 60 + 37);
  assert.equal(kathmandu.localMinute(morning), 517);
  const kiritimati = dayClock(juneSolstice, 'Pacific/Kiritimati');
  assert.equal(new Date(kiritimati.instant(0)).toISOString(), '2026-06-20T10:00:00.000Z');
  assert.equal(new Date(kiritimati.instant(1440)).toISOString(), '2026-06-21T10:00:00.000Z');
});

test('skips the missing Stockholm spring hour and still evaluates the entire real day', () => {
  const date = dateAt(2026, 2, 29);
  const solar = study(date);
  assert.equal(solar.clock.instant(120), null);
  assert.equal(solar.clock.instant(175), null);
  assert.equal(new Date(solar.clock.instant(180)).toISOString(), '2026-03-29T01:00:00.000Z');
  assert.equal(solar.path.length, 23 * 60 / 5);
  assert.ok(!solar.path.some(({ minute }) => minute >= 120 && minute < 180));
});

test('chooses the first instance of the repeated Stockholm autumn hour and studies both instances', () => {
  const date = dateAt(2026, 9, 25);
  const solar = study(date);
  assert.equal(new Date(solar.clock.instant(150)).toISOString(), '2026-10-25T00:30:00.000Z');
  assert.equal(solar.clock.localMinute(Date.UTC(2026, 9, 25, 1, 30)), 150);
  assert.equal(solar.path.length, 25 * 60 / 5);
  assert.equal(solar.path.filter(({ minute }) => minute === 150).length, 2);
});

test('handles a 30-minute daylight-saving transition and a historically skipped date', () => {
  const lordHowe = dayClock(dateAt(2026, 9, 4), 'Australia/Lord_Howe');
  assert.equal(lordHowe.instant(120), null);
  assert.equal(lordHowe.instant(145), null);
  assert.equal(new Date(lordHowe.instant(150)).toISOString(), '2026-10-03T15:30:00.000Z');
  assert.equal((lordHowe.instant(1440) - lordHowe.instant(0)) / minuteMillis, 23 * 60 + 30);
  const samoa = dayClock(dateAt(2011, 11, 30), 'Pacific/Apia');
  assert.equal(samoa.instant(0), null);
  assert.equal(samoa.instant(720), null);
  assert.ok(Number.isFinite(samoa.instant(1440)));
});

test('reproduces Stockholm sunrise, sunset and noon elevation around both solstices', () => {
  // Published local-time benchmark: https://www.timeanddate.com/sun/sweden/stockholm?month=6&year=2026
  const summer = study(juneSolstice, openStockholm);
  const winter = study(decemberSolstice, openStockholm);
  near(summer.sunrise, 3 * 60 + 31, 2);
  near(summer.sunset, 22 * 60 + 8, 2);
  near(winter.sunrise, 8 * 60 + 43, 2);
  near(winter.sunset, 14 * 60 + 48, 2);
  const summerPeak = summer.path.reduce((highest, point) => point.elevation > highest.elevation ? point : highest);
  near(summerPeak.elevation, 54.1, .2);
  near(summerPeak.minute, 12 * 60 + 49, 3);
});

test('changes exposure with the season in both hemispheres', () => {
  const sydney = { lat: -33.8688, lon: 151.2093, timezone: 'Australia/Sydney', buildings: [hostBuilding] };
  const northPlacement = { ...southPlacement, facadeId: '0:0' };
  const australWinter = study(juneSolstice, sydney, balconySpace, northPlacement);
  const australSummer = study(decemberSolstice, sydney, balconySpace, northPlacement);
  assert.ok(australSummer.sunset - australSummer.sunrise > australWinter.sunset - australWinter.sunrise + 240);
  assert.ok(australSummer.totals[0] > australWinter.totals[0] + 240);
  const summer = study(juneSolstice);
  const winter = study(decemberSolstice);
  assert.equal(summer.totals.length, 7);
  assert.ok(summer.totals.every((minutes, index) => minutes > winter.totals[index]));
  assert.ok(summer.totals.every((minutes) => minutes % 5 === 0));
});

test('reports polar night and midnight sun without fabricated horizon crossings', () => {
  const tromso = { lat: 69.6492, lon: 18.9553, timezone: 'Europe/Oslo', buildings: [hostBuilding] };
  const winter = study(decemberSolstice, tromso);
  const summer = study(juneSolstice, tromso);
  assert.equal(winter.polar, 'Below horizon');
  assert.equal(summer.polar, 'All day');
  for (const solar of [winter, summer]) {
    assert.equal(solar.sunrise, null);
    assert.equal(solar.sunset, null);
  }
  assert.deepEqual(winter.totals, Array(7).fill(0));
  assert.deepEqual(summer.totals, Array(7).fill(1440));
});

test('anchors a balcony to the chosen facade and distributes the light samples', () => {
  const house = hostBuilding;
  const space = balconySpace;
  const geo = spaceGeometry([house], space, { ...southPlacement, facadeId: '0:1' });
  assert.equal(geo.host, house);
  near(geo.height, 9.28, 1e-9);
  near(geo.facing[0], 1, 1e-9);
  near(geo.facing[1], 0, 1e-9);
  near(geo.anchor[0], 4.08, 1e-9);
  assert.equal(geo.zones.length, 6);
  assert.ok(geo.zones.every((point) => point[0] > 4));
  near(geo.zones[1][1] - geo.zones[0][1], space.width / 3, 1e-9);
  assert.ok(geo.zones[3][0] > geo.zones[0][0]);
});

test('does not estimate balcony exposure until a facade and floor are explicitly assigned', () => {
  assert.equal(spaceGeometry(stockholm.buildings, balconySpace), null);
  assert.equal(spaceGeometry(stockholm.buildings, defaultSpace, southPlacement), null);
  assert.equal(spaceGeometry(stockholm.buildings, balconySpace, { ...southPlacement, buildingId: 'removed' }), null);
  const daily = studyDay(juneSolstice, stockholm, defaultSpace, null);
  assert.deepEqual(daily.totals, []);
  assert.ok(daily.sunset > daily.sunrise);
});

test('snaps to different facade sides, clamps the width at corners, and respects a courtyard', () => {
  const facades = buildingFacades(hostBuilding);
  for (const [coordinates, bearing] of [[[-1, -3.1], 0], [[4.1, 0], 90], [[1, 3.1], 180], [[-4.1, 0], 270]]) {
    const { facadeId } = nearestFacade(facades, coordinates, 2.5, 1);
    assert.equal(facades.find(({ id }) => id === facadeId).bearing, bearing);
  }
  assert.equal(nearestFacade(facades, [0, 0], 2.5, 1), null);
  assert.equal(nearestFacade(facades, [4.1, 0], 10), null);
  near(nearestFacade(facades, [-4, -3], 2.5).offset, 1.25 / 8, 1e-9);
  const courtyard = { ...hostBuilding, polygon: [...hostBuilding.polygon].reverse(), holes: [rect(-2, -2, 4, 4)] };
  const geo = spaceGeometry([courtyard], balconySpace, { ...southPlacement, facadeId: '1:0' });
  assert.equal(geo.facade.courtyard, true);
  assert.equal(geo.facade.bearing, 180);
  assert.equal(pointInBuilding(geo.center, courtyard), false);
});

test('accounts for the host wall, balcony cover, and competing building heights', () => {
  const space = { ...defaultSpace, floor: 0 };
  const geo = spaceGeometry([hostBuilding], space, southPlacement);
  const direction = { azimuth: 180, elevation: 25 };
  const sample = (solar, buildings = [], height = geo.height, config = space) =>
    receivesSun(geo.center, height, solar, [hostBuilding, ...buildings], geo, config);
  assert.equal(sample(direction), true);
  assert.equal(sample({ ...direction, azimuth: 0 }), false);
  assert.equal(sample({ ...direction, elevation: 0 }), false);
  assert.equal(sample(direction, [footprint(-2, 6, 4, 2, 5)]), false);
  assert.equal(sample(direction, [footprint(-2, 6, 4, 2, 5)], 7), true);
  assert.equal(sample({ ...direction, elevation: 80 }, [], geo.height, { ...space, cover: true }), false);
  assert.equal(sample(direction, [], geo.height, { ...space, cover: true }), true);
});

test('preserves concave vector footprints, courtyard holes and distances', () => {
  const concave = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]];
  assert.equal(pointInPolygon([.5, 3], concave), true);
  assert.equal(pointInPolygon([2, 2], concave), false);
  near(distanceToPolygon([2, 2], concave), 1, 1e-9);
  near(distanceToPolygon([5, 2], concave), Math.sqrt(2), 1e-9);
  const courtyard = footprint(0, 0, 10, 10, 3, { holes: [rect(4, 4, 2, 2)] });
  assert.equal(pointInBuilding([5, 5], courtyard), false);
  assert.equal(pointInBuilding([3.5, 5], courtyard), true);
  assert.equal(onGround([courtyard], 5, 5, 180, 75), true);
  assert.equal(onGround([courtyard], 5, 5, 180, 30), false);
});

test('validates practical plot outlines and rejects invalid or crossed vertices', () => {
  const lShape = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]];
  assert.equal(outlineIssue(lShape), '');
  assert.equal(areaOf(lShape), 7);
  assert.equal(areaOf([...lShape].reverse()), 7);
  assert.deepEqual(boundsOf(lShape), { minX: 0, minY: 0, maxX: 4, maxY: 4 });
  assert.deepEqual(centerOf(lShape), [2, 2]);
  assert.match(outlineIssue([[0, 0], [4, 4], [0, 4], [4, 0]]), /without crossing/);
  assert.match(outlineIssue([[0, 0], [0, 0], [1, 1]]), /distinct/);
  assert.match(outlineIssue([[0, 0], [1, 1], [501, 0]]), /between/);
  assert.match(outlineIssue([[0, 0], [0, 1], [NaN, 5]]), /between/);
  assert.match(outlineIssue([[0, 0], [.1, 0], [.1, .1]]), /area/);
  assert.match(outlineIssue([[0, 0], [1, 0]]), /3 and 100/);
});

test('starts with no features and derives the addressed study outline from mapped buildings', () => {
  assert.deepEqual(initialPlot({ buildings: [] }).features, []);
  const host = footprint(-3, -2, 6, 4, 9, { host: true, minHeight: 2, holes: [rect(-1, -1, 2, 2)] });
  const live = initialPlot({ buildings: [host, footprint(5, 5, 2, 2, 6)] });
  assert.equal(live.boundaryType, 'Estimated study outline');
  assert.equal(live.features[0].label, 'Address building');
  assert.equal(live.features[0].minHeight, 2);
  assert.deepEqual(live.features[0].holes, host.holes);
  assert.deepEqual(boundsOf(live.boundary), { minX: -13, minY: -12, maxX: 13, maxY: 12 });
});

test('road-aware estimates stay back from mapped streets and preserve a measured outline', () => {
  const host = footprint(-4, -3, 8, 6, 9, { host: true });
  const before = initialPlot({ buildings: [host] });
  const street = { kind: 'minor', points: [[-25, 10], [25, 8]] };
  const bridge = { kind: 'primary', bridge: true, points: [[-25, -8], [25, -8]] };
  const driveway = { kind: 'service', points: [[9, -18], [9, 18]] };
  const site = { buildings: [host], streets: [street, bridge, driveway] };
  const updated = restorePlot(site, before);
  assert.ok(updated.boundary.every(([x, y]) => y <= 9 - .04 * x - 3.14));
  assert.equal(boundsOf(updated.boundary).minY, -13);
  assert.equal(boundsOf(updated.boundary).maxX, 14);
  assert.ok(host.polygon.every((point) => pointInPolygon(point, updated.boundary)));
  const measured = { ...before, boundaryType: 'User-drawn boundary' };
  assert.deepEqual(restorePlot(site, measured), measured);
});

test('corrected outlines replace saved tile pieces and retain the saved plants and manual edits', () => {
  const west = footprint(-6, -4, 6.1, 8, 9, { host: true });
  const east = footprint(-.1, -4, 6.1, 8, 9);
  const saved = initialPlot({ buildings: [west, east] });
  const plant = { id: 'my-lavender', kind: 'plant', x: -5, y: 8, width: .32, depth: .32, height: 0, plantId: 'lavender' };
  const edited = { ...saved.features[1], id: 'my-garage', source: 'Edited mapped footprint', label: 'My garage' };
  saved.features.push(plant, edited);
  const complete = footprint(-6, -4, 12, 8, 9, { host: true });
  const result = restorePlot({ buildings: [complete], outlinesCorrected: true }, saved);
  assert.equal(result.features.length, 3);
  assert.equal(result.features[0].id, 'building-0');
  assert.deepEqual(result.features[0].points, complete.polygon);
  assert.deepEqual(result.features.slice(1), [plant, edited]);
});

test('casts a directionally and dimensionally consistent hedge shadow', () => {
  const hedge = { kind: 'hedge', x: 0, y: 0, width: 8, depth: .5, height: 2, angle: 90 };
  const footprint = geometryOf(hedge);
  near(areaOf(footprint), 4, .0001);
  near(boundsOf(footprint).maxX, .25, .0001);
  near(boundsOf(footprint).maxY, 4, .0001);
  assert.equal(onGround([hedge], -2, 0, 90, 30), false);
  assert.equal(onGround([hedge], -5, 0, 90, 30), true);
  assert.equal(onGround([hedge], 2, 0, 90, 30), true);
  assert.equal(onGround([hedge], -2, 5, 90, 30), true);
});

test('lets sun pass beneath raised volumes and an elevated tree crown', () => {
  const raised = footprint(1, -1, 4, 2, 4, { minHeight: 2 });
  assert.equal(onGround([raised], 0, 0, 90, 10), true);
  assert.equal(onGround([raised], 0, 0, 90, 30), false);
  assert.equal(onGround([raised], 0, 0, 90, 30, 6), true);

  const tree = { kind: 'tree', x: 2, y: 0, width: 3, depth: 3, height: 6, angle: 0 };
  assert.equal(onGround([tree], 0, 0, 90, 10), true);
  assert.equal(onGround([tree], 0, 0, 90, 60), false);
  assert.equal(onGround([tree], 0, 3, 90, 60), true);
  assert.equal(onGround([tree], 0, 0, 90, -10), false);
});

test('grids only open ground within the property and keeps a courtyard sample', () => {
  const boundary = [[0, 0], [8, 0], [8, 3], [3, 3], [3, 8], [0, 8]];
  const house = footprint(.4, .4, 2.2, 2.2, 4, { holes: [rect(1, 1, .75, .75)] });
  const exposure = calculateExposure({ boundary, features: [house] }, juneSolstice, openStockholm);
  assert.ok(exposure.cells.length > 200);
  assert.ok(exposure.cells.every(({ x, y }) => pointInPolygon([x, y], boundary)));
  assert.ok(exposure.cells.every(({ x, y }) => !pointInBuilding([x, y], house)));
  assert.ok(exposure.cells.some(({ x, y }) => pointInPolygon([x, y], house.holes[0])));
  assert.ok(exposure.cells.every(({ minutes }) => minutes >= 0 && minutes <= 1440 && minutes % sampleInterval === 0));
});

test('captures seasonal changes in a representative planting zone and categorizes exposure', () => {
  const zone = { id: 'bed', kind: 'bed', x: 0, y: 1, width: 10, depth: 8 };
  const plot = { boundary: ground, features: [zone] };
  const summer = zoneCells(calculateExposure(plot, juneSolstice, openStockholm), zone);
  const winter = zoneCells(calculateExposure(plot, decemberSolstice, openStockholm), zone);
  assert.ok(summer.length > 100 && winter.length === summer.length);
  assert.ok(summer.every(({ x, y }) => pointInPolygon([x, y], geometryOf(zone))));
  const average = (cells) => cells.reduce((sum, { minutes }) => sum + minutes, 0) / cells.length;
  assert.ok(average(summer) > average(winter) + 360);
  for (const [minutes, band] of [[0, 0], [119, 0], [120, 1], [240, 2], [719, 5], [720, 6], [1440, 6]]) {
    assert.equal(exposureBand(minutes), band);
  }
});

test('finds a sunset in the final five minutes of a northern study date without counting another sample', () => {
  const northernSite = { lat: 67, lon: 18, timezone: 'Europe/Stockholm', buildings: [] };
  const solar = study(dateAt(2026, 4, 29), northernSite);
  near(solar.sunset, 23 * 60 + 58, 1);
  assert.equal(solar.path.length, 24 * 60 / 5);
  assert.equal(solar.path.at(-1).minute, 23 * 60 + 55);
  assert.equal(solar.polar, '—');
});

test('samples valid small beds between grid centers without copying unrelated ground exposure', () => {
  const plot = { boundary: rect(0, 0, 2, 2), features: [footprint(.5, .5, .5, .5, 4)] };
  const site = { lat: 0, lon: 0, timezone: 'UTC' };
  const grid = preparePlot(plot);
  const exposure = calculateExposure(plot, dateAt(2026, 2, 21), site);
  const smallBed = { kind: 'bed', x: .4, y: .51, width: .1, depth: .1, height: 0 };
  assert.ok(!exposure.cells.some(({ x, y }) => pointInPolygon([x, y], geometryOf(smallBed))));
  const readings = zoneCells(exposure, smallBed, grid);
  assert.deepEqual(readings, [{ x: .4, y: .51, minutes: 380 }]);
  assert.equal(exposure.cells.find(({ x, y }) => x === .375 && y === .625).minutes, 370);
  assert.deepEqual(zoneCells(exposure, { ...smallBed, x: .55, y: .56 }, grid), []);
  assert.deepEqual(zoneCells(exposure, { ...smallBed, x: 2.02, y: .67 }, grid), []);
});

test('the exposure worker returns a correlated result and reports computation errors', { timeout: 5000 }, async (t) => {
  const { once } = await import('node:events');
  const { Worker } = await import('node:worker_threads');
  const script = `
    const { parentPort, workerData } = require('node:worker_threads');
    globalThis.self = { postMessage: (result) => parentPort.postMessage(result) };
    import(workerData).then(() => parentPort.on('message', data => self.onmessage({ data })));
  `;
  const worker = new Worker(script, { eval: true, workerData: new URL('../docs/plot-worker.mjs', import.meta.url).href });
  t.after(() => worker.terminate());

  const plot = { boundary: rect(0, 0, 1, 1), features: [] };
  const date = juneSolstice.getTime();
  const site = { lat: 59.3293, lon: 18.0686, timezone: 'Europe/Stockholm' };
  const success = once(worker, 'message');
  worker.postMessage({ id: 54, plot, date, site });
  const [{ id, result }] = await success;
  assert.equal(id, 54);
  assert.deepEqual(result, calculateExposure(plot, juneSolstice, site));

  const failure = once(worker, 'message');
  worker.postMessage({ id: 55, plot, date, site: { ...site, timezone: 'invalid/timezone' } });
  const [response] = await failure;
  assert.equal(response.id, 55);
  assert.match(response.error, /time zone/i);
});
