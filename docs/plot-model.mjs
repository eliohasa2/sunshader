import { bearingVector, clamp, dayClock, distanceToPolygon, distanceToRing, dot, pointInPolygon, radians, rect, sunPosition } from './model.mjs?v=seasons';
import { streetStyles } from './streets.mjs?v=geocoder-resilient';

export const featureTypes = {
  house: { label: 'House', dimensions: [12, 9, 6], solid: true },
  garage: { label: 'Garage or shed', dimensions: [6, 4, 3], solid: true },
  greenhouse: { label: 'Greenhouse', dimensions: [3, 2, 2.4], solid: true },
  hedge: { label: 'Hedge', dimensions: [8, .65, 1.8], solid: true, linear: true },
  fence: { label: 'Fence', dimensions: [8, .14, 1.5], solid: true, linear: true },
  vehicle: { label: 'Car', dimensions: [1.85, 4.4, 1.5], solid: true },
  tree: { label: 'Tree', dimensions: [4, 4, 5], crown: true },
  shrub: { label: 'Shrub', dimensions: [1.4, 1.4, 1.3], crown: true },
  bed: { label: 'Planting bed', dimensions: [6, 3, 0], zone: true },
  garden: { label: 'Garden zone', dimensions: [8, 5, 0], zone: true },
  patio: { label: 'Patio or driveway', dimensions: [5, 5, 0] },
  path: { label: 'Path', dimensions: [6, 1.2, 0] },
  plant: { label: 'Plant marker', dimensions: [.7, .7, 0], crown: true },
};

export const areaOf = (points) => Math.abs(points.reduce((total, [x, y], i) => {
  const [nx, ny] = points[(i + 1) % points.length];
  return total + x * ny - nx * y;
}, 0)) / 2;

export function boundsOf(points) {
  return points.reduce((box, [x, y]) => ({ minX: Math.min(x, box.minX), minY: Math.min(y, box.minY),
    maxX: Math.max(x, box.maxX), maxY: Math.max(y, box.maxY) }),
  { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
}

export function geometryOf(feature) {
  if (feature.points) return feature.points;
  const { x, y, width, depth } = feature;
  const rotate = (feature.angle ?? 0) * radians;
  const cosine = Math.cos(rotate), sine = Math.sin(rotate);
  const ring = featureTypes[feature.kind].crown
    ? Array.from({ length: 32 }, (_, i) => {
      const theta = i * Math.PI / 16;
      const radius = feature.kind === 'plant' ? 1 : .9 + .08 * Math.cos(theta * 7) + .05 * Math.sin(theta * 3);
      return [radius * width / 2 * Math.cos(theta), radius * depth / 2 * Math.sin(theta)];
    })
    : rect(-width / 2, -depth / 2, width, depth);
  return ring.map(([px, py]) => [x + px * cosine - py * sine, y + px * sine + py * cosine]);
}

export function centerOf(points) {
  const { minX, minY, maxX, maxY } = boundsOf(points);
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

export function outlineIssue(points) {
  if (points.length < 3 || points.length > 100) return 'Enter between 3 and 100 corners.';
  if (points.some((point) => point.length !== 2 || point.some((value) => !Number.isFinite(value) || Math.abs(value) > 500))) {
    return 'Enter an east and south coordinate between −500 and 500 m on each line.';
  }
  const equal = (a, b) => a[0] === b[0] && a[1] === b[1];
  const between = (a, b, p) => p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0])
    && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
  const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (equal(a, b)) return 'Each corner needs a distinct position.';
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      const c = points[j], d = points[(j + 1) % points.length];
      const c1 = cross(a, b, c), c2 = cross(a, b, d), a1 = cross(c, d, a), a2 = cross(c, d, b);
      if (c1 * c2 < 0 && a1 * a2 < 0 || !c1 && between(a, b, c) || !c2 && between(a, b, d)
        || !a1 && between(c, d, a) || !a2 && between(c, d, b)) return 'Corners must follow the perimeter without crossing.';
    }
  }
  if (areaOf(points) < .25) return 'The outline needs an area of at least 0.25 m².';
  return '';
}

function clipOutline(outline, distance) {
  const clipped = [];
  for (const [index, current] of outline.entries()) {
    const previous = outline[(index + outline.length - 1) % outline.length];
    const before = distance(previous), after = distance(current);
    if ((before > 0) !== (after > 0)) {
      const t = before / (before - after);
      const crossing = previous.map((coordinate, axis) => coordinate + (current[axis] - coordinate) * t);
      if (Math.abs(before) > 1e-7 && Math.abs(after) > 1e-7) clipped.push(crossing);
    }
    if (after >= -1e-7) clipped.push(current);
  }
  return clipped;
}

export function estimatedBoundary(site, host) {
  const anchor = host ? centerOf(host.points) : [0, 0];
  const building = host?.points ?? [anchor];
  const { minX, minY, maxX, maxY } = boundsOf(host?.points ?? rect(-12, -12, 24, 24));
  let outline = rect(minX - 10, minY - 10, maxX - minX + 20, maxY - minY + 20);
  for (const { kind, points, name, labelsOnly, bridge } of site.streets ?? []) {
    if (labelsOnly || bridge || !streetStyles[kind] || ['path', 'track', 'pedestrian'].includes(kind)
      || kind === 'service' && !name) continue;
    const clearance = streetStyles[kind].width / 2 + .75;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (Math.min(a[0], b[0]) > maxX + 10 + clearance || Math.max(a[0], b[0]) < minX - 10 - clearance
          || Math.min(a[1], b[1]) > maxY + 10 + clearance || Math.max(a[1], b[1]) < minY - 10 - clearance) continue;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 1) continue;
      const tangent = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const normal = [-tangent[1], tangent[0]];
      const relative = ([x, y]) => [x - a[0], y - a[1]];
      const along = outline.map((point) => dot(relative(point), tangent));
      if (Math.max(...along) < 0 || Math.min(...along) > length) continue;
      const sign = Math.sign(dot(relative(anchor), normal));
      const distance = (point) => sign * dot(relative(point), normal) - clearance;
      if (!sign || building.some((point) => distance(point) < 0) || outline.every((point) => distance(point) >= 0)) continue;
      const clipped = clipOutline(outline, distance);
      if (!outlineIssue(clipped)) outline = clipped;
    }
  }
  return outline;
}

export function initialPlot(site) {
  const features = site.buildings.map((building, index) => ({
    id: `building-${index}`, label: building.host ? building.assignment === 'Nearest mapped facade' ? 'Closest mapped building' : 'Address building' : `Nearby building ${index + 1}`,
    kind: 'house', height: building.height, minHeight: building.minHeight, points: building.polygon,
    holes: building.holes, incomplete: building.clipped === true, source: 'Mapped footprint', host: Boolean(building.host),
  }));
  const host = features.find(({ host }) => host);
  return { boundary: estimatedBoundary(site, host), boundaryType: 'Estimated study outline', features };
}

export function restorePlot(site, saved) {
  const fresh = initialPlot(site);
  if (!saved) return fresh;
  const repairs = new Map(), keepers = new Map();
  if (site.outlinesCorrected) {
    // Match repairs by geometry so existing feature IDs, deletions and edits stay intact.
    for (const old of saved.features) {
      if (old.source !== 'Mapped footprint' || !old.points) continue;
      const area = areaOf(old.points);
      const matched = fresh.features.find((item) => area > areaOf(item.points) * .12
        && old.points.every((point) => distanceToPolygon(point, item.points) < .8));
      if (!matched) continue;
      repairs.set(old.id, matched);
      if (!keepers.has(matched) || old.host) keepers.set(matched, old.id);
    }
  }
  const features = saved.features.flatMap((item) => {
    const repair = repairs.get(item.id);
    if (!repair) return [item];
    if (keepers.get(repair) !== item.id) return [];
    return [{ ...repair, id: item.id }];
  });
  const host = features.find(({ host }) => host);
  const boundary = saved.boundaryType.startsWith('Estimated') && site.streets?.length && !site.streetsPartial
    ? estimatedBoundary(site, host) : saved.boundary;
  return { ...saved, boundary, features };
}

function insideSolid(point, obstacle) {
  return pointInPolygon(point, obstacle.points) && !obstacle.holes.some((ring) => pointInPolygon(point, ring));
}

export function preparePlot(plot) {
  const features = plot.features.map((feature) => {
    const points = geometryOf(feature);
    return { ...feature, points, height: plot.balconyRoofs?.[feature.id] ?? feature.height,
      holes: feature.holes ?? [], bounds: boundsOf(points) };
  });
  const solids = features.filter(({ kind, height }) => height > 0 && featureTypes[kind].solid);
  for (const volume of plot.balconySolids ?? []) {
    solids.push({ ...volume, holes: [], bounds: boundsOf(volume.points) });
  }
  const crowns = features.filter(({ kind, height }) => height > 0 && featureTypes[kind].crown);
  const bounds = boundsOf(plot.boundary);
  return { ...plot, bounds, features, solids, crowns };
}

function edgeHit(px, py, vx, vy, near, far, points) {
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j], b = points[i];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const determinant = vx * ey - vy * ex;
    if (Math.abs(determinant) < 1e-8) continue;
    const ax = a[0] - px, ay = a[1] - py;
    const distance = (ax * ey - ay * ex) / determinant;
    const edge = (ax * vy - ay * vx) / determinant;
    if (distance > near && distance < far && edge >= 0 && edge <= 1) return true;
  }
  return false;
}

function solidBlocks(solid, x, y, z, vx, vy, vz) {
  const { bounds, minHeight = 0, height } = solid;
  let near = Math.max(.001, (minHeight - z) / vz);
  let far = (height - z) / vz;
  if (far <= near) return false;
  if (Math.abs(vx) < 1e-8) {
    if (x < bounds.minX || x > bounds.maxX) return false;
  } else {
    const t1 = (bounds.minX - x) / vx, t2 = (bounds.maxX - x) / vx;
    near = Math.max(near, Math.min(t1, t2));
    far = Math.min(far, Math.max(t1, t2));
  }
  if (Math.abs(vy) < 1e-8) {
    if (y < bounds.minY || y > bounds.maxY) return false;
  } else {
    const t1 = (bounds.minY - y) / vy, t2 = (bounds.maxY - y) / vy;
    near = Math.max(near, Math.min(t1, t2));
    far = Math.min(far, Math.max(t1, t2));
  }
  if (far <= near) return false;
  // Probe just inside the clipped ray so that touching an exterior face is deterministic.
  const probe = Math.min(near + 1e-5, (near + far) / 2);
  return insideSolid([x + probe * vx, y + probe * vy], solid)
    || edgeHit(x, y, vx, vy, near, far, solid.points)
    || solid.holes.some((ring) => edgeHit(x, y, vx, vy, near, far, ring));
}

function crownBlocks(feature, x, y, z, vx, vy, vz) {
  const low = feature.kind === 'tree' ? feature.height * .28 : 0;
  if (z >= feature.height) return false;
  const angle = -(feature.angle ?? 0) * radians;
  const c = Math.cos(angle), s = Math.sin(angle);
  const rx = feature.width / 2, ry = feature.depth / 2, rz = (feature.height - low) / 2;
  const dx = x - feature.x, dy = y - feature.y;
  const px = (dx * c - dy * s) / rx, py = (dx * s + dy * c) / ry, pz = (z - low - rz) / rz;
  const tx = (vx * c - vy * s) / rx, ty = (vx * s + vy * c) / ry, tz = vz / rz;
  const norm = tx * tx + ty * ty + tz * tz;
  const distance = Math.max(0, -(px * tx + py * ty + pz * tz) / norm);
  return (px + tx * distance) ** 2 + (py + ty * distance) ** 2 + (pz + tz * distance) ** 2 <= 1;
}

export function rayFor(solar) {
  if (!solar || solar.elevation <= 0) return null;
  return [...bearingVector(solar.azimuth), Math.tan(Math.min(solar.elevation, 89.99) * radians)];
}

export function litAt(plot, x, y, ray, height = .12) {
  if (!ray) return false;
  const [vx, vy, vz] = ray;
  return !plot.solids.some((feature) => solidBlocks(feature, x, y, height, vx, vy, vz))
    && !plot.crowns.some((feature) => crownBlocks(feature, x, y, height, vx, vy, vz));
}

export const sampleInterval = 10;
export function calculateExposure(plot, date, site) {
  const grid = preparePlot(plot);
  const clock = dayClock(date, site.timezone);
  const start = clock.instant(0) ?? clock.instant(60) ?? clock.instant(120);
  const end = clock.instant(1440) ?? clock.instant(1500) ?? clock.instant(1560);
  const rays = [];
  for (let time = start; start != null && end != null && time < end; time += sampleInterval * 60000) {
    const ray = rayFor(sunPosition(time + sampleInterval * 30000, site.lat, site.lon));
    if (ray) rays.push(ray);
  }
  const { minX, minY, maxX, maxY } = grid.bounds;
  const step = Math.max(.25, Math.ceil(Math.max(Math.sqrt(areaOf(plot.boundary) / 2900), (maxX - minX) / 100, (maxY - minY) / 100) * 4) / 4);
  const cells = [];
  for (let y = minY + step / 2; y < maxY; y += step) {
    for (let x = minX + step / 2; x < maxX; x += step) {
      if (!pointInPolygon([x, y], plot.boundary)) continue;
      const structure = grid.solids.some((feature) => (feature.minHeight ?? 0) <= .12 && insideSolid([x, y], feature));
      if (structure) continue;
      const minutes = rays.reduce((sum, ray) => sum + (litAt(grid, x, y, ray) ? sampleInterval : 0), 0);
      cells.push({ x, y, minutes });
    }
  }
  return { step, cells, rays };
}

export function isPlantablePoint(plot, x, y) {
  return pointInPolygon([x, y], plot.boundary)
    && !plot.solids.some((item) => (item.minHeight ?? 0) <= .12 && insideSolid([x, y], item));
}

export function hasGardenRoom(plot, x, y, spread, excludeId) {
  if (!isPlantablePoint(plot, x, y)) return false;
  const point = [x, y], radius = spread / 2;
  if (distanceToRing(point, plot.boundary) < radius) return false;
  if (plot.solids.some(({ minHeight = 0, points, holes }) => minHeight <= .12
    && [points, ...holes].some((ring) => distanceToRing(point, ring) < radius))) return false;
  return !plot.features.some((item) => item.id !== excludeId && featureTypes[item.kind].crown
    && Math.hypot(item.x - x, item.y - y) < radius + Math.min(item.width, item.depth) / 2);
}

export function zoneCells(exposure, feature, plot) {
  if (!exposure) return [];
  if (!feature) return exposure.cells;
  const points = geometryOf(feature);
  const cells = exposure.cells.filter(({ x, y }) => pointInPolygon([x, y], points));
  if (cells.length || !plot || !exposure.rays || !featureTypes[feature.kind].zone) return cells;
  // Small beds can fall between grid centers. Sample only a real open point inside the bed and plot.
  const [x, y] = centerOf(points);
  if (!pointInPolygon([x, y], points) || !isPlantablePoint(plot, x, y)) return cells;
  const minutes = exposure.rays.reduce((sum, ray) => sum + (litAt(plot, x, y, ray) ? sampleInterval : 0), 0);
  return [{ x, y, minutes }];
}

export function exposureBand(minutes) {
  return clamp(Math.floor(minutes / 120), 0, 6);
}
