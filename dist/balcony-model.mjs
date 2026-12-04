import { balconyFootprint, defaultSpace, spaceGeometry } from './model.mjs?v=seasons';

export const footprintSignature = (building) => building ? JSON.stringify([building.polygon, building.holes]) : null;

function addressBuilding(buildings) {
  const visible = buildings.filter(({ visible }) => visible !== false);
  return visible.find(({ host }) => host) ?? visible[0];
}

export function newBalcony(buildings, balconies = [], id = crypto.randomUUID()) {
  let number = 1;
  while (balconies.some(({ name }) => name === `Balcony ${number}`)) number++;
  const building = addressBuilding(buildings);
  return { id, name: `Balcony ${number}`, buildingId: building?.id ?? null,
    footprint: footprintSignature(building), placement: null, space: { ...defaultSpace } };
}

function readSpace(space) {
  const size = (value, min, max, fallback) => Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  const floor = Number.isInteger(space?.floor) && space.floor >= 0 && space.floor <= 90 ? space.floor : null;
  return { floor, width: size(space?.width, .6, 30, defaultSpace.width),
    depth: size(space?.depth, .4, 12, defaultSpace.depth), cover: space?.cover === true };
}

export function restoreBalconies(saved, legacy, buildings) {
  const old = Array.isArray(saved?.balconies) ? saved.balconies
    : legacy ? [{ ...legacy, id: 'legacy-balcony', name: 'Balcony 1' }] : [];
  const balconies = [];
  for (const record of old) {
    if (typeof record?.id !== 'string' || !record.id || balconies.some(({ id }) => id === record.id)) continue;
    const balcony = newBalcony(buildings, balconies, record.id);
    balcony.name = typeof record.name === 'string' && record.name.trim() ? record.name.trim().slice(0, 48) : balcony.name;
    const building = buildings.find(({ id }) => id === record.buildingId) ?? addressBuilding(buildings);
    balcony.buildingId = building?.id ?? null;
    balcony.footprint = footprintSignature(building);
    balcony.space = readSpace(record.space);
    if (record.buildingId === balcony.buildingId && record.footprint === balcony.footprint
        && balconyFootprint(building, balcony.space, record.placement)) balcony.placement = record.placement;
    balconies.push(balcony);
  }
  if (!balconies.length) balconies.push(newBalcony(buildings));
  const balconyId = balconies.some(({ id }) => id === saved?.balconyId) ? saved.balconyId : balconies[0].id;
  return { balconies, balconyId };
}

export function propertyBalconies(balconies, buildings) {
  return balconies.flatMap((record) => {
    const { id, name, buildingId, space, placement } = record;
    const footprint = spaceGeometry(buildings, space, placement)
      ?? balconyFootprint(buildings.find((building) => building.id === buildingId), space, placement);
    return footprint ? [{ id, name, space, ...footprint, height: footprint.height ?? null }] : [];
  });
}

export function balconySolids(balconies) {
  return balconies.flatMap(({ id, corners, height, space }) => {
    if (height == null) return [];
    const slab = { balconyId: id, points: corners, minHeight: height - .18, height };
    if (!space.cover) return [slab];
    return [slab, { balconyId: id, points: corners, minHeight: height + 2.85, height: height + 3.03 }];
  });
}

export function balconyRoofHeights(balconies) {
  const heights = new Map();
  for (const { host, height } of balconies) {
    if (height == null) continue;
    const required = height + 2.7;
    if (required > (heights.get(host.id) ?? host.height)) heights.set(host.id, required);
  }
  return Object.fromEntries(heights);
}
