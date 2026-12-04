import assert from 'node:assert/strict';
import { test } from 'node:test';
import { footprintSignature, newBalcony, restoreBalconies } from '../dist/balcony-model.mjs';
import { defaultSpace, rect, spaceGeometry } from '../dist/model.mjs';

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
