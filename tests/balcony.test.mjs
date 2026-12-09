import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balconyRoofHeights, balconySolids, footprintSignature, newBalcony, propertyBalconies, restoreBalconies } from '../docs/balcony-model.mjs';
import { defaultSpace, rect, spaceGeometry } from '../docs/model.mjs';

import { litAt, preparePlot, rayFor } from '../docs/plot-model.mjs';

const building = { id: 'house', polygon: rect(-5, -4, 10, 8), holes: [], height: 15, host: true };
const north = { buildingId: building.id, facadeId: '0:0', offset: .4 };
const south = { buildingId: building.id, facadeId: '0:2', offset: .7 };

test('multiple balcony positions and settings survive storage and switching independently', () => {
  const front = { ...newBalcony([building], [], 'front'), name: 'Front', placement: north,
    space: { floor: 2, width: 2, depth: 1.4, cover: false } };
  const rear = { ...newBalcony([building], [front], 'rear'), name: 'Rear', placement: south,
    space: { floor: 4, width: 3, depth: 1.8, cover: true } };
  const draft = newBalcony([building], [], 'draft');
  assert.deepEqual(draft.space, defaultSpace);
  assert.equal(draft.placement, null);
  const stored = JSON.parse(JSON.stringify({ balconies: [front, rear], balconyId: 'rear' }));
  const restored = restoreBalconies(stored, null, [building]);
  assert.deepEqual(restored, stored);
  assert.equal(spaceGeometry([building], front.space, front.placement).facade.bearing, 0);
  assert.equal(spaceGeometry([building], rear.space, rear.placement).facade.bearing, 180);
  assert.equal(newBalcony([building], [draft], 'next').name, 'Balcony 2');
});

test('the original single-balcony record is migrated, with invalid footprints clearing only the position', () => {
  const originalSpace = { ...defaultSpace, floor: 3, cover: true };
  const old = { space: originalSpace, buildingId: building.id, placement: north, footprint: footprintSignature(building) };
  const migrated = restoreBalconies(null, old, [building]);
  const [original] = migrated.balconies;
  assert.equal(migrated.balconyId, original.id);
  assert.deepEqual(original.space, originalSpace);
  assert.deepEqual(original.placement, north);
  const secondBuilding = { ...building, id: 'garage' };
  const second = { ...newBalcony([secondBuilding], [original], 'next'),
    space: { ...defaultSpace, floor: 1 }, placement: { ...south, buildingId: secondBuilding.id } };
  const repaired = restoreBalconies({ balconies: [original, second], balconyId: second.id }, null, [
    { ...building, polygon: rect(-6, -4, 11, 8) }, secondBuilding,
  ]);
  assert.equal(repaired.balconies[0].placement, null);
  assert.deepEqual(repaired.balconies[0].space, originalSpace);
  assert.deepEqual(repaired.balconies[1], second);
  assert.equal(repaired.balconyId, second.id);
});

test('placed decks and covers cast property shadows at their measured floor height', () => {
  const lower = { ...newBalcony([building], [], 'lower'), placement: south, space: { ...defaultSpace, floor: 2 } };
  const draft = { ...newBalcony([building], [lower], 'draft'), placement: north };
  const balconies = propertyBalconies([lower, draft], [building]);
  assert.equal(balconies.length, 2);
  assert.equal(balconies[0].height, 6.28);
  assert.equal(balconies[1].height, null);
  const deck = balconySolids(balconies);
  assert.equal(deck.length, 1);
  const boundary = rect(-12, -12, 24, 24);
  const ray = rayFor({ azimuth: 180, elevation: 89 });
  const point = balconies[0].center;
  assert.equal(litAt(preparePlot({ boundary, features: [] }), ...point, ray), true);
  const layered = preparePlot({ boundary, features: [], balconySolids: deck });
  assert.equal(litAt(layered, ...point, ray), false);
  assert.equal(litAt(layered, ...point, ray, 6.63), true);
  const covered = propertyBalconies([{ ...lower, space: { ...lower.space, cover: true } }], [building]);
  const roof = preparePlot({ boundary, features: [], balconySolids: balconySolids(covered) });
  assert.equal(litAt(roof, ...point, ray, 6.63), false);
});

test('a saved balcony above the mapped roof extends the study model without editing the saved building', () => {
  const record = { ...newBalcony([building], [], 'tall'), placement: south, space: { ...defaultSpace, floor: 6 } };
  const roofs = balconyRoofHeights(propertyBalconies([record], [building]));
  const host = { id: building.id, kind: 'house', points: building.polygon, height: building.height };
  const model = preparePlot({ boundary: rect(-12, -12, 24, 24), features: [host], balconyRoofs: roofs });
  assert.equal(model.solids[0].height, 20.98);
  assert.equal(host.height, 15);
});
