import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nearbyStreetNames, projectFromSite, siteStreets } from '../dist/streets.mjs';

test('nearby street names deduplicate by name, measuring from line segments rather than endpoints', () => {
  const roads = [
    { name: 'Hantverkargatan', kind: 'minor', points: [[-90, -14], [90, -14]] },
    { name: 'Hantverkargatan', kind: 'minor', points: [[-13, -32], [13, -31]] },
    { name: 'Norr Mälarstrand', kind: 'secondary', points: [[-72, 39], [80, 52]] },
    { name: '', kind: 'service', points: [[-1, 0], [1, 0]] },
    { name: 'Duplicate coordinates', kind: 'path', points: [[2, 2], [2, 2]] },
  ];
  const names = nearbyStreetNames(roads);
  assert.deepEqual(names.map(({ name }) => name), ['Hantverkargatan', 'Norr Mälarstrand']);
  assert.equal(names[0].distance, 14);
  assert.deepEqual(names[0].point, [0, -14]);
});

test('the signed projection wraps the date line and illustrative streets are clearly labeled', () => {
  const [x, y] = projectFromSite({ lat: 0, lon: 179.9999 }, -179.9999, .0001);
  assert.ok(Math.abs(x - 22.264) < .001);
  assert.ok(Math.abs(y + 11.1132) < .001);
  assert.ok(siteStreets({ sample: true }).filter(({ name }) => name).every(({ name }) => name.startsWith('Sample ')));
  assert.deepEqual(siteStreets({ streetsUnavailable: true }), []);
});
