import { clamp, radians } from './model.mjs';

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
  if (!site.sample) return site.streets ?? [];
  return [
    { name: 'Sample access street', kind: 'minor', points: [[-23, -8], [-7, -7], [13, -5.8], [35, -5.9], [60, -8], [76, -10]] },
    { name: 'Sample side street', kind: 'service', points: [[57, -7.5], [56.5, 6], [57, 25], [58, 46], [67, 60]] },
    { name: 'Sample footpath', kind: 'path', points: [[-4.8, -6.8], [-5, 13], [-5.4, 33], [-4, 50], [11, 55], [25, 55], [52, 54]] },
    { name: '', kind: 'service', points: [[12.2, -5.9], [11.6, -2.5], [10, 0]] },
  ];
}

