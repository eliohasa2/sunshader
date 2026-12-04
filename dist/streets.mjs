import { clamp, radians } from './model.mjs?v=seasons';

// OpenMapTiles transport classes. Widths here are schematic display widths in meters.
export const streetStyles = {
  motorway: { width: 9, label: 'Motorway' }, trunk: { width: 8, label: 'Main road' },
  primary: { width: 7.5, label: 'Main road' }, secondary: { width: 6.6, label: 'Through road' },
  tertiary: { width: 5.7, label: 'Connecting street' }, minor: { width: 4.8, label: 'Local street' },
  service: { width: 3, label: 'Access street' }, track: { width: 2.4, label: 'Track' },
  path: { width: 1.4, label: 'Path' }, pedestrian: { width: 2.5, label: 'Pedestrian street' },
};

export function projectFromSite(site, lon, lat) {
  const lonScale = 111320 * Math.max(.001, Math.cos(site.lat * radians));
  return [((lon - site.lon + 540) % 360 - 180) * lonScale, (site.lat - lat) * 111132];
}

export function closestOnLine(point, points) {
  let nearest = null;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1];
    const dx = points[i][0] - x, dy = points[i][1] - y;
    if (!dx && !dy) continue;
    const t = clamp(((point[0] - x) * dx + (point[1] - y) * dy) / (dx * dx + dy * dy), 0, 1);
    const at = [x + dx * t, y + dy * t];
    const distance = Math.hypot(point[0] - at[0], point[1] - at[1]);
    if (!nearest || distance < nearest.distance) nearest = { point: at, distance };
  }
  return nearest;
}

export const streetStudyRadius = 240;

export function projectStreets(site, entries) {
  const unique = new Map();
  for (const { coordinates, kind, name, labelsOnly, bridge } of entries) {
    if (coordinates.some(([lon, lat]) => !Number.isFinite(lon) || !Number.isFinite(lat))) continue;
    const points = coordinates.map(([lon, lat]) => projectFromSite(site, lon, lat));
    const closest = closestOnLine([0, 0], points);
    if (!closest || closest.distance > streetStudyRadius) continue;
    const forward = points.map((point) => point.map((value) => value.toFixed(1)).join(','));
    const order = forward.join('/'), reverse = [...forward].reverse().join('/');
    const key = `${kind}:${labelsOnly}:${bridge}:${name}:${order < reverse ? order : reverse}`;
    if (!unique.has(key)) unique.set(key, { points, kind, name, labelsOnly, bridge, distance: closest.distance });
  }
  return [...unique.values()].sort((a, b) => a.distance - b.distance).slice(0, 500);
}

const localHighways = new Set(['residential', 'living_street', 'unclassified', 'road']);
const pathHighways = new Set(['footway', 'cycleway', 'steps', 'bridleway', 'corridor']);

export function overpassStreets(site, elements) {
  const entries = elements.flatMap(({ type, tags, geometry }) => {
    if (type !== 'way' || !Array.isArray(geometry) || geometry.length < 2 || typeof tags?.highway !== 'string'
        || tags.tunnel && tags.tunnel !== 'no' || tags.indoor === 'yes' || tags.location === 'underground') return [];
    const highway = tags.highway.replace(/_link$/, '');
    const kind = localHighways.has(highway) ? 'minor' : pathHighways.has(highway) ? 'path' : highway;
    if (!Object.hasOwn(streetStyles, kind)) return [];
    const coordinates = geometry.map((node) => [node?.lon, node?.lat]);
    const name = String(tags.name ?? tags['name:en'] ?? tags.ref ?? '').trim();
    return [{ coordinates, kind, name, labelsOnly: false, bridge: Boolean(tags.bridge && tags.bridge !== 'no') }];
  });
  return projectStreets(site, entries);
}

export function nearbyStreetNames(streets, point = [0, 0]) {
  const named = new Map();
  for (const street of streets) {
    if (!street.name) continue;
    const closest = closestOnLine(point, street.points);
    if (!closest) continue;
    const previous = named.get(street.name);
    const road = street.kind !== 'path';
    const previousRoad = previous?.kind !== 'path';
    if (previous && ((road === previousRoad && closest.distance >= previous.distance) || !road && previousRoad)) continue;
    named.set(street.name, { ...street, ...closest });
  }
  return [...named.values()].sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name));
}

export function siteStreets(site) {
  return site.streets ?? [];
}
