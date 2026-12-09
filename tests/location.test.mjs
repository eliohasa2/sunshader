import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enrichLocation, searchAddress, summarizeClimate, toBuildings } from '../docs/location.mjs';
import { dateAt, defaultSpace, lightClass, recommendPlants } from '../docs/model.mjs';
import { closestOnLine, nearbyStreetNames, projectFromSite, siteStreets } from '../docs/streets.mjs';
import { decodeBuildingTile, decodeStreetTile, fetchVectorStreets } from '../docs/vector-buildings.mjs';
import { PbfWriter } from '../docs/vendor/pbf.mjs';

const stockholmCityHall = { name: 'Stockholm City Hall', lat: 59.32747, lon: 18.05415 };
const berlin = { name: 'Berlin Town Hall', lat: 52.51861, lon: 13.40825 };
const nullIsland = { name: 'Pinned coordinates', lat: 0, lon: 0 };

function photonPoint(street, housenumber, postcode, city, lon, lat, extras = {}) {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { street, housenumber, postcode, city, country: 'Sweden', ...extras },
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function geoPoint(site, east, south) {
  return {
    lon: site.lon + east / (111320 * Math.cos(site.lat * Math.PI / 180)),
    lat: site.lat - south / 111132,
  };
}

function rectangle(site, x, y, width, depth) {
  return [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth], [x, y]]
    .map(([east, south]) => geoPoint(site, east, south));
}

function osmBuilding(site, id, x, y, width, depth, tags = {}) {
  return { type: 'way', id, tags: { building: 'yes', ...tags }, geometry: rectangle(site, x, y, width, depth) };
}

function historicalDaily() {
  const time = [], temperature_2m_min = [];
  const lows = [-13, -17, -15];
  for (let year = 2023; year <= 2025; year++) {
    for (let month = 0; month < 12; month++) {
      const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      for (let day = 1; day <= days; day++) {
        time.push(new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10));
        const minimum = 5 - 9 * Math.cos((month + .25) * Math.PI / 6) + (day % 5 - 2) * .5;
        temperature_2m_min.push(month === 0 && day === 17 ? lows[year - 2023] : minimum);
      }
    }
  }
  return { time, temperature_2m_min };
}

const zigzag = (n) => n < 0 ? -2 * n - 1 : 2 * n;

function tilePolygon([x, y], width, height) {
  return [9, zigzag(x), zigzag(y), 26, zigzag(width), 0,
    0, zigzag(height), zigzag(-width), 0, 15];
}

function tileLine([x, y], [dx, dy]) {
  return [9, zigzag(x), zigzag(y), 10, zigzag(dx), zigzag(dy)];
}

function vectorTile(layers) {
  const writer = new PbfWriter();
  for (const [name, features] of Object.entries(layers)) {
    writer.writeMessage(3, (items, layer) => {
      layer.writeStringField(1, name);
      const keys = [...new Set(items.flatMap(({ properties }) => Object.keys(properties)))];
      const values = [];
      for (const feature of items) {
        const tags = Object.entries(feature.properties).flatMap(([key, value]) => {
          values.push(value);
          return [keys.indexOf(key), values.length - 1];
        });
        layer.writeMessage(2, (item, pbf) => {
          pbf.writeVarintField(1, item.id);
          pbf.writePackedVarint(2, tags);
          pbf.writeVarintField(3, item.type);
          pbf.writePackedVarint(4, item.geometry);
        }, feature);
      }
      for (const key of keys) layer.writeStringField(3, key);
      for (const value of values) layer.writeMessage(4, (item, pbf) => {
        if (typeof item === 'boolean') pbf.writeBooleanField(7, item);
        else if (typeof item === 'number') pbf.writeDoubleField(3, item);
        else pbf.writeStringField(1, item);
      }, value);
      layer.writeVarintField(5, 4096);
      layer.writeVarintField(15, 2);
    }, features);
  }
  return writer.finish();
}

function tileCenter(site) {
  const radians = site.lat * Math.PI / 180;
  const world = 2 ** 14;
  const x = world * (site.lon + 180) / 360;
  const y = world * (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
  return { x: Math.floor(x), y: Math.floor(y), px: Math.round(x % 1 * 4096), py: Math.round(y % 1 * 4096) };
}

test('latitude and longitude input bypasses Photon and rejects coordinates outside the globe', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', () => assert.fail('Coordinate input must bypass geocoding'));
  assert.deepEqual(await searchAddress('-33.8568, +151.2153'), [{
    name: '-33.85680, 151.21530', subtitle: 'Pinned coordinates', lat: -33.8568, lon: 151.2153, locator: 'Coordinates',
  }]);
  assert.equal((await searchAddress('90, 180'))[0].lat, 90);
  await assert.rejects(searchAddress('90.1, 18'), RangeError);
  await assert.rejects(searchAddress('59, -180.001'), RangeError);
  assert.equal(request.mock.callCount(), 0);
});

test('Photon deduplicates results without merging matching street numbers in different towns', async (t) => {
  const stockholm = photonPoint('Storgatan', '4', '114 51', 'Stockholm', 18.0821, 59.3347, { osm_id: 53891932, osm_type: 'W' });
  const uppsala = photonPoint('Storgatan', '4', '753 31', 'Uppsala', 17.64216, 59.8598);
  const area = photonPoint(undefined, undefined, undefined, 'Stockholm', 18.0686, 59.3293, { name: 'Norrmalm' });
  const request = t.mock.method(globalThis, 'fetch', async (input, config) => {
    const url = new URL(input);
    assert.equal(url.host, 'photon.komoot.io');
    assert.equal(url.searchParams.get('q'), 'Storgatan 4, Centrum');
    assert.equal(url.searchParams.get('limit'), '6');
    assert.equal(config.credentials, 'omit');
    assert.equal(config.referrerPolicy, 'no-referrer');
    return json({ type: 'FeatureCollection', features: [null, stockholm, structuredClone(stockholm), uppsala, area,
      { type: 'Feature', geometry: null, properties: { name: 'Malformed point' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [18, 59] } },
      photonPoint('Impossible point', '1', '120 10', 'Invalid', 206, 93)] });
  });
  const candidates = await searchAddress('Storgatan 4, Centrum');
  assert.deepEqual(candidates.map(({ name, subtitle, locator }) => [name, subtitle, locator]), [
    ['Storgatan 4', '114 51, Stockholm, Sweden', 'Address match'],
    ['Storgatan 4', '753 31, Uppsala, Sweden', 'Address match'],
    ['Norrmalm', 'Stockholm, Sweden', 'Approximate location'],
  ]);
  assert.equal(candidates[0].street, 'Storgatan');
  assert.equal(candidates[2].street, null);
  assert.equal(candidates[0].osmId, 53891932);
  assert.equal(candidates[0].osmType, 'W');
  assert.deepEqual(await searchAddress('Storgatan 4, Centrum'), candidates);
  assert.equal(request.mock.callCount(), 1);
});

test('an empty Photon collection stays empty without calling the fallback', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempts++;
    return json({ type: 'FeatureCollection', features: [] });
  });
  assert.deepEqual(await searchAddress('Unlisted QA address, Sweden'), []);
  assert.equal(attempts, 1);
});

test('a temporarily blocked Photon falls back to Nominatim and keeps its address mapping', async (t) => {
  const hosts = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    hosts.push(url.host);
    if (url.host === 'photon.komoot.io') return json({ error: 'Rate limited' }, 429);
    assert.equal(url.searchParams.get('format'), 'jsonv2');
    assert.equal(url.searchParams.get('addressdetails'), '1');
    return json([{ place_id: 280522871, osm_type: 'way', osm_id: 1879842, lat: '51.5034878', lon: '-0.1276965',
      name: 'Downing Street', display_name: '10 Downing Street, London',
      address: { house_number: '10', road: 'Downing Street', postcode: 'SW1A 2AA', city: 'London', country: 'United Kingdom' } }]);
  });
  const matches = await searchAddress('10 Downing Street');
  assert.deepEqual(hosts, ['photon.komoot.io', 'nominatim.openstreetmap.org']);
  assert.deepEqual(matches, [{
    name: 'Downing Street 10', subtitle: 'SW1A 2AA, London, United Kingdom', lat: 51.5034878, lon: -0.1276965,
    locator: 'Address match', street: 'Downing Street', osmId: 1879842, osmType: 'W',
  }]);
});

test('after Photon fails, later searches skip the retired service', async (t) => {
  const hosts = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    hosts.push(new URL(input).host);
    return json([{ place_id: 1, osm_type: 'node', osm_id: 2, lat: '59.3', lon: '18.0',
      name: 'Testgatan', address: { road: 'Testgatan', postcode: '111 20', city: 'Stockholm', country: 'Sweden' } }]);
  });
  const matches = await searchAddress('Retired QA address, Sweden');
  assert.deepEqual(hosts, ['nominatim.openstreetmap.org']);
  assert.equal(matches[0].name, 'Testgatan');
  assert.equal(matches[0].osmType, 'N');
});

test('search rejects after Nominatim fails twice, retrying transient errors once', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (input) => {
    assert.equal(new URL(input).host, 'nominatim.openstreetmap.org');
    attempts++;
    throw new TypeError('Nominatim offline');
  });
  await assert.rejects(searchAddress('Offline QA address, Sweden'), /Nominatim offline/);
  assert.equal(attempts, 2);
});

test('Overpass ring assembly keeps a courtyard open, removes duplicate ways and honors an exact building ID', () => {
  const site = { ...stockholmCityHall, osmId: 301, osmType: 'W' };
  const outer = rectangle(site, -18, -12, 36, 24);
  const hole = rectangle(site, -5, -4, 10, 8);
  const relation = { type: 'relation', id: 201, tags: { building: 'civic', height: '12,5 m' }, members: [
    { type: 'way', ref: 202, role: 'outer', geometry: outer.slice(0, 3) },
    { type: 'way', ref: 203, role: 'outer', geometry: outer.slice(2).reverse() },
    { type: 'way', ref: 204, role: 'inner', geometry: hole },
  ] };
  const results = toBuildings([
    relation,
    { ...osmBuilding(site, 204, -5, -4, 10, 8), tags: { building: 'yes' } },
    osmBuilding(site, 301, 19, -4, 7, 9, { height: '42 ft' }),
    osmBuilding(site, 302, -26, 10, 5, 5, { 'building:levels': '3' }),
    osmBuilding(site, 303, 40, 0, 6, 4),
    osmBuilding(site, 304, 70, 0, 8, 8, { building: 'no' }),
    osmBuilding(site, 305, 138, 0, 8, 8),
  ], site);
  assert.equal(results.length, 4);
  const byID = Object.fromEntries(results.map((building) => [building.id, building]));
  assert.equal(byID[201].holes.length, 1);
  assert.equal(byID[201].polygon.length, 4);
  assert.equal(byID[201].height, 12.5);
  assert.ok(Math.abs(byID[301].height - 12.8016) < 1e-8);
  assert.equal(byID[301].host, true);
  assert.equal(byID[301].assignment, 'Nearest mapped facade');
  assert.equal(byID[302].heightSource, 'level estimate');
  assert.equal(byID[302].height, 9);
  assert.equal(byID[303].heightSource, 'assumed height');
});

test('geometric building matching prefers the footprint containing the address pin', () => {
  const site = berlin;
  const results = toBuildings([
    osmBuilding(site, 501, 6, -7, 8, 16),
    osmBuilding(site, 502, -4, -7, 8, 16),
    osmBuilding(site, 503, -42, -7, 8, 16),
  ], site);
  assert.equal(results[0].id, 502);
  assert.equal(results[0].assignment, 'At the address pin');
  assert.equal(results.filter(({ host }) => host).length, 1);
  assert.ok(toBuildings([osmBuilding(site, 504, 31, 31, 9, 9)], site).every(({ host }) => !host));
});

test('vector tiles identify cuts and retain exterior outlines for balcony placement', () => {
  const feature = (id, properties, geometry) => ({ id, type: 3, properties, geometry });
  const encoded = vectorTile({ building: [
    feature(5521, { render_height: 23, render_min_height: 8, hide_3d: false }, tilePolygon([1901, 1702], 26, 37)),
    feature(5522, { render_height: 10, render_min_height: 10, hide_3d: false }, tilePolygon([1927, 1702], 24, 37)),
    feature(5523, { render_height: 33, render_min_height: 0, hide_3d: true }, tilePolygon([1882, 1702], 70, 37)),
    feature(5524, { render_height: 12 }, tilePolygon([4130, 1702], 30, 37)),
    feature(5525, { render_height: 12 }, tilePolygon([-64, 1702], 30, 37)),
  ] });
  const footprints = decodeBuildingTile(encoded, 9013, 4811, 14);
  assert.deepEqual(footprints.map(({ id, tags, minHeight, outlineOnly, clipped }) => [id, tags.height, minHeight, outlineOnly, clipped]), [
    ['5521/0', 23, 8, false, false], ['5522/0', 10, 0, false, false], ['5523/0', 33, 0, true, false],
    ['5524/0', 12, 0, false, true], ['5525/0', 12, 0, false, true],
  ]);
  assert.deepEqual(footprints[0].geometry[0], footprints[0].geometry.at(-1));
  assert.deepEqual(decodeBuildingTile(new Uint8Array(), 9013, 4811, 14), []);
});

test('climate summaries represent multiple winters and decline sparse historical records', () => {
  const weather = historicalDaily();
  weather.temperature_2m_min[0] = null;
  weather.temperature_2m_min[1] = 'not a temperature';
  const results = summarizeClimate(weather);
  assert.equal(results.annualLow, -15);
  assert.equal(results.monthlyLows.length, 12);
  assert.ok(results.monthlyLows[0] < -4);
  assert.ok(results.monthlyLows[6] > 12);
  assert.equal(summarizeClimate({ time: weather.time.slice(0, 45), temperature_2m_min: weather.temperature_2m_min.slice(0, 45) }), null);
});

test('missing tiles and an incomplete Overpass instance fall back to another provider without losing climate', async (t) => {
  const calls = [];
  let streetsRecovered = false;
  const request = t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    calls.push(url);
    if (url.host === 'archive-api.open-meteo.com') {
      assert.equal(url.searchParams.get('timezone'), 'auto');
      assert.equal(url.searchParams.get('daily'), 'temperature_2m_min,temperature_2m_max,precipitation_sum');
      assert.equal(Number(url.searchParams.get('latitude')), stockholmCityHall.lat);
      const start = Number(url.searchParams.get('start_date').slice(0, 4));
      const end = Number(url.searchParams.get('end_date').slice(0, 4));
      assert.equal(end - start, 2);
      return json({ timezone: 'Europe/Stockholm', elevation: 22, daily: historicalDaily() });
    }
    if (url.host === 'tiles.openfreemap.org') return json({ error: 'Upstream unavailable' }, 503);
    assert.match(url.searchParams.get('data'), /around:\d+,59\.32747,18\.05415/);
    if (url.host === 'overpass-api.de') return json({ elements: [], remark: 'runtime error: query timed out' });
    assert.equal(url.host, 'overpass.private.coffee');
    if (url.searchParams.get('data').includes('["highway"]')) {
      if (!streetsRecovered) return json({}, 503);
      const { lat, lon } = stockholmCityHall;
      return json({ elements: [
        { type: 'way', tags: { highway: 'residential', name: 'Museum Road' }, geometry: [{ lat: lat + .00019, lon: lon - .0003 }, { lat: lat + .00019, lon: lon + .0003 }] },
      ] });
    }
    return json({ elements: [osmBuilding(stockholmCityHall, 10501, -10, -9, 20, 18, { 'building:levels': '4' })] });
  });
  const result = await enrichLocation(stockholmCityHall);
  assert.equal(result.buildingProvider, 'OpenStreetMap via Overpass');
  assert.equal(result.buildingsUnavailable, false);
  assert.equal(result.buildings[0].height, 12);
  assert.equal(result.buildings[0].host, true);
  assert.equal(result.timezoneSource, 'Open-Meteo');
  assert.equal(result.timezone, 'Europe/Stockholm');
  assert.equal(result.elevation, 22);
  assert.equal(result.climate.annualLow, -15);
  for (const tag of ['building', 'highway']) {
    assert.deepEqual(calls.filter((url) => url.searchParams.get('data')?.includes(`["${tag}"]`)).map(({ host }) => host),
      ['overpass-api.de', 'overpass.private.coffee']);
  }
  assert.equal(result.streetsUnavailable, true);
  const count = request.mock.callCount();
  streetsRecovered = true;
  const recovered = await enrichLocation(stockholmCityHall);
  assert.equal(recovered.buildings[0].id, 10501);
  assert.equal(recovered.streetsUnavailable, false);
  assert.equal(recovered.streetProvider, 'OpenStreetMap via Overpass');
  assert.equal(recovered.streets[0].kind, 'minor');
  assert.equal(recovered.streets[0].labelsOnly, false);
  assert.deepEqual(nearbyStreetNames(recovered.streets).map(({ name }) => name), ['Museum Road']);
  assert.ok(request.mock.callCount() > count, 'a location without street data should be retryable');
});

test('weather archive failure falls back to timezone lookup and incomplete providers can recover', async (t) => {
  let recovered = false;
  t.mock.method(globalThis, 'fetch', async (input) => {
    const { host } = new URL(input);
    if (host === 'archive-api.open-meteo.com') {
      return recovered ? json({ timezone: 'Europe/Berlin', elevation: 42, daily: historicalDaily() }) : json({}, 503);
    }
    if (host === 'api.open-meteo.com') return json({ timezone: 'Europe/Berlin', elevation: 42 });
    if (host === 'tiles.openfreemap.org') return json({}, 502);
    return recovered ? json({ elements: [osmBuilding(berlin, 4102, -15, -12, 32, 24, { height: '24 m' })] }) : json({}, 502);
  });
  const partial = await enrichLocation(berlin);
  assert.equal(partial.buildingsUnavailable, true);
  assert.deepEqual(partial.buildings, []);
  assert.equal(partial.timezone, 'Europe/Berlin');
  assert.equal(partial.climate, null);
  assert.equal(partial.elevation, 42);
  recovered = true;
  const result = await enrichLocation(berlin);
  assert.equal(result.buildingsUnavailable, false);
  assert.equal(result.buildings[0].height, 24);
  assert.ok(result.climate);
});

test('an unmapped location is distinct from a network failure and stays usable in UTC', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async (input) => {
    const { host } = new URL(input);
    return host === 'overpass-api.de' ? json({ elements: [] }) : json({}, 503);
  });
  const result = await enrichLocation(nullIsland);
  assert.equal(result.buildingsUnavailable, false);
  assert.deepEqual(result.buildings, []);
  assert.equal(result.timezoneSource, 'fallback');
  assert.equal(result.timezone, 'UTC');
  assert.equal(result.climate, null);
  assert.ok(request.mock.callCount() >= 3);
});

test('forecast timezone repairs invalid archive timezone without discarding history or elevation', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const { host } = new URL(input);
    calls.push(host);
    if (host === 'archive-api.open-meteo.com') return json({ timezone: 'Invalid/Local', elevation: 22, daily: historicalDaily() });
    if (host === 'api.open-meteo.com') return json({ timezone: 'Europe/Stockholm', elevation: 28 });
    if (host === 'overpass-api.de') return json({ elements: [] });
    return json({}, 503);
  });
  const result = await enrichLocation({ ...stockholmCityHall, lat: 59.331 });
  assert.equal(result.timezone, 'Europe/Stockholm');
  assert.equal(result.timezoneSource, 'Open-Meteo');
  assert.equal(result.elevation, 22);
  assert.equal(result.climate.annualLow, -15);
  assert.ok(calls.includes('api.open-meteo.com'));
});

test('street decoding separates labels and surfaces and excludes underground or indoor ways', () => {
  const feature = (id, properties, type = 2) => ({ id, type, properties,
    geometry: type === 2 ? tileLine([1800, 1900], [91, 20]) : tilePolygon([1800, 1900], 91, 20) });
  const encoded = vectorTile({
    transportation: [
      feature(1, { class: 'secondary' }),
      feature(2, { class: 'path', subclass: 'pedestrian', brunnel: 'bridge' }),
      feature(3, { class: 'minor', brunnel: 'tunnel' }),
      feature(4, { class: 'path', indoor: true }),
      feature(5, { class: 'rail' }),
      feature(6, { class: 'pedestrian' }, 3),
    ],
    transportation_name: [feature(7, { class: 'secondary', 'name:latin': 'Hantverkargatan' }),
      feature(8, { class: 'primary', ref: 'E4' }), feature(9, { class: 'minor' })],
  });
  const streets = decodeStreetTile(encoded, 9013, 4811, 14);
  assert.deepEqual(streets.map(({ name, kind, labelsOnly, bridge }) => [name, kind, labelsOnly, bridge]), [
    ['', 'secondary', false, false], ['', 'pedestrian', false, true],
    ['Hantverkargatan', 'secondary', true, false], ['E4', 'primary', true, false],
  ]);
  assert.ok(streets.every(({ coordinates }) => coordinates.length === 2));
});

test('enrichment uses shared tiles for live buildings and named streets and caches complete data', async (t) => {
  const site = { name: 'Helsinki Central Library Oodi', lat: 60.17415, lon: 24.93828 };
  const { x, y, px, py } = tileCenter(site);
  const building = { id: 234, type: 3, properties: { render_height: 16 }, geometry: tilePolygon([px - 22, py - 22], 44, 44) };
  const local = { id: 557, type: 2, properties: { class: 'minor', name: 'Töölönlahdenkatu' }, geometry: tileLine([px - 85, py + 45], [170, 0]) };
  const remote = { id: 558, type: 2, properties: { class: 'primary', name: 'Outside the study' }, geometry: tileLine([px - 85, py + 1300], [170, 0]) };
  const payload = vectorTile({ building: [building], transportation: [local], transportation_name: [local, remote] });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    requests.push(url.href);
    if (url.host === 'archive-api.open-meteo.com') return json({ timezone: 'Europe/Helsinki', elevation: 13, daily: historicalDaily() });
    if (url.pathname === '/planet') return json({ maxzoom: 14, tiles: ['https://tiles.openfreemap.org/planet/fixture/{z}/{x}/{y}.pbf'] });
    assert.equal(url.host, 'tiles.openfreemap.org');
    return new Response(url.pathname.endsWith(`/14/${x}/${y}.pbf`) ? payload : new Uint8Array());
  });
  const result = await enrichLocation(site);
  assert.equal(result.buildingProvider, 'OpenFreeMap');
  assert.equal(result.buildings[0].host, true);
  assert.equal(result.buildings[0].heightSource, 'tile estimate');
  assert.equal(result.streetsUnavailable, false);
  assert.equal(result.streetsPartial, false);
  assert.deepEqual(nearbyStreetNames(result.streets).map(({ name }) => name), ['Töölönlahdenkatu']);
  assert.ok(result.streets[0].distance >= 10 && result.streets[0].distance <= 20);
  assert.equal(requests.filter((request) => request.endsWith(`/14/${x}/${y}.pbf`)).length, 1);
  const count = requests.length;
  assert.deepEqual(await enrichLocation(site), result);
  assert.equal(requests.length, count);
});

test('a tile cut near the address is replaced by the full OpenStreetMap building', async (t) => {
  const site = { lat: 58.61, lon: 9890 / 2 ** 14 * 360 - 180 + .00025, osmType: 'W', osmId: 4311 };
  const { x, y, px, py } = tileCenter(site);
  const clipped = { id: 4311, type: 3, properties: { render_height: 9 }, geometry: tilePolygon([-64, py - 22], px + 85, 44) };
  const near = vectorTile({ building: [clipped] });
  const intact = osmBuilding(site, 4311, -25, -7, 42, 15, { height: '9' });
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.host === 'archive-api.open-meteo.com') return json({ timezone: 'Europe/Stockholm', daily: historicalDaily() });
    if (url.pathname === '/planet') return json({ maxzoom: 14, tiles: ['https://tiles.openfreemap.org/planet/fixture/{z}/{x}/{y}.pbf'] });
    if (url.host !== 'tiles.openfreemap.org') return json({ elements: [intact] });
    return new Response(url.pathname.endsWith(`/14/${x}/${y}.pbf`) ? near : new Uint8Array());
  });
  const result = await enrichLocation(site);
  assert.equal(result.buildingProvider, 'OpenStreetMap via Overpass');
  assert.equal(result.outlinesCorrected, true);
  assert.equal(result.buildings.length, 1);
  assert.equal(result.buildings[0].host, true);
  assert.equal(result.buildings[0].clipped, false);
  assert.ok(Math.min(...result.buildings[0].polygon.map(([east]) => east)) < -24.9);
  assert.ok(Math.max(...result.buildings[0].polygon.map(([east]) => east)) > 16.9);
});

test('same-coordinate address candidates keep their own exact OpenStreetMap building IDs', async (t) => {
  const pin = { lat: 59, lon: 18, osmType: 'W' };
  const buildings = [osmBuilding(pin, 5001, -3, -5, 6, 10), osmBuilding(pin, 5002, 11, -5, 6, 10)];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const { host, pathname } = new URL(input);
    if (host === 'archive-api.open-meteo.com') return json({ timezone: 'Europe/Stockholm', daily: historicalDaily() });
    if (pathname === '/planet') return json({ maxzoom: 14, tiles: ['https://tiles.openfreemap.org/planet/fixture/{z}/{x}/{y}.pbf'] });
    if (host === 'tiles.openfreemap.org') return new Response(new Uint8Array());
    assert.equal(host, 'overpass-api.de');
    return json({ elements: buildings });
  });
  const first = await enrichLocation({ ...pin, name: 'West building entrance', osmId: 5001 });
  const second = await enrichLocation({ ...pin, name: 'East building entrance', osmId: 5002 });
  assert.equal(first.buildingProvider, 'OpenStreetMap via Overpass');
  assert.equal(first.buildings.find(({ host }) => host)?.id, 5001);
  assert.equal(second.buildings.find(({ host }) => host)?.id, 5002);
});

test('partial street tiles keep the available road and can retry the failed neighboring tiles', async (t) => {
  const site = { lat: 51.4779, lon: 0 };
  const { x, y, px, py } = tileCenter(site);
  const road = { id: 21, type: 2, properties: { class: 'minor', name: 'Blackheath Avenue' },
    geometry: tileLine([px, py + 40], [180, 0]) };
  const payload = vectorTile({ transportation: [road] });
  let recovered = false, delivered = 0;
  t.mock.method(globalThis, 'fetch', async (input) => {
    const { pathname } = new URL(input);
    if (pathname === '/planet') return json({ maxzoom: 14, tiles: ['https://tiles.openfreemap.org/planet/fixture/{z}/{x}/{y}.pbf'] });
    if (pathname.endsWith(`/14/${x}/${y}.pbf`)) {
      delivered++;
      return new Response(payload);
    }
    return recovered ? new Response(new Uint8Array()) : json({}, 503);
  });
  const partial = await fetchVectorStreets(site);
  assert.equal(partial.partial, true);
  assert.deepEqual(nearbyStreetNames(partial.streets).map(({ name }) => name), ['Blackheath Avenue']);
  recovered = true;
  const complete = await fetchVectorStreets(site);
  assert.deepEqual(complete, { ...partial, partial: false });
  assert.equal(delivered, 1, 'retrying a neighboring tile should preserve the successful cached tile');
});

test('nearby streets are sorted by segment distance and repeat names appear only once', () => {
  const streets = [
    { name: 'Town road', points: [[-60, 30], [60, 30]] },
    { name: 'Garden path', points: [[-40, 4], [40, 4]] },
    { name: 'Garden path', points: [[-5, 22], [15, 22]], labelsOnly: true },
    { name: 'Unmeasurable point', points: [[2, 2], [2, 2]] },
    { name: '', points: [[-40, 2], [40, 2]] },
  ];
  assert.deepEqual(nearbyStreetNames(streets).map(({ name, distance }) => [name, distance]), [['Garden path', 4], ['Town road', 30]]);
  assert.deepEqual(closestOnLine([4, 3], [[0, 0], [2, 0]])?.point, [2, 0]);
  assert.ok(Math.abs(projectFromSite({ lat: 0, lon: 179.999 }, -179.999, 0)[0] - 222.64) < .001);
  assert.deepEqual(siteStreets({}), []);
});


test('sun, seasonal lows, dimensions and sheltered zones jointly rank balcony plants', () => {
  const hoursByZone = [5, 1, 3, 6, 455 / 60, 350 / 60, 4.75].map((hours) => Math.round(hours * 60));
  const weather = summarizeClimate(historicalDaily());
  const summer = recommendPlants(hoursByZone, weather, dateAt(2026, 6, 15), defaultSpace);
  const winter = recommendPlants(hoursByZone, weather, dateAt(2026, 0, 15), defaultSpace);
  const narrow = recommendPlants(hoursByZone, null, dateAt(2026, 6, 15), { ...defaultSpace, width: .75 });
  const find = (recommendations, id) => recommendations.find((item) => item.id === id);
  assert.equal(find(summer, 'lavender').options[0].index, 3);
  assert.equal(find(summer, 'fern').options[0].index, 0);
  assert.equal(find(summer, 'fern').options[0].penalty, 0);
  assert.equal(find(summer, 'basil').seasonal, false);
  assert.equal(find(winter, 'basil').seasonal, true);
  assert.ok(find(winter, 'basil').score < find(summer, 'basil').score);
  assert.equal(find(summer, 'rosemary').overwinter, true);
  assert.equal(find(narrow, 'fern').fits, false);
  assert.equal(find(narrow, 'basil').fits, true);
  assert.deepEqual([2.99, 3, 5.99, 6].map(lightClass), ['shade', 'part', 'part', 'sun']);
});
