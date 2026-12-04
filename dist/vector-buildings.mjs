import { PbfReader } from './vendor/pbf.mjs';
import { VectorTile } from './vendor/vector-tile.mjs';
import { clamp, radians } from './model.mjs';

let manifest;
async function request(url, format) {
  const response = await fetch(url, { signal: AbortSignal.timeout(6200), credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`Vector tiles returned ${response.status}`);
  return response[format]();
}

function tileCoordinate(lat, lon, zoom) {
  const size = 2 ** zoom;
  const north = clamp(lat, -85.051128, 85.051128) * radians;
  return [size * (lon + 180) / 360, size * (1 - Math.asinh(Math.tan(north)) / Math.PI) / 2];
}

export function decodeBuildingTile(buffer, x, y, z) {
  const layer = new VectorTile(new PbfReader(new Uint8Array(buffer))).layers.building;
  if (!layer) return [];
  const results = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3 || feature.properties.hide_3d === true) continue;
    const { geometry } = feature.toGeoJSON(x, y, z);
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const height = Number(feature.properties.render_height);
    const minHeight = Number(feature.properties.render_min_height);
    for (const [index, polygon] of polygons.entries()) {
      const [geometry, ...holes] = polygon.map((ring) => ring.map(([lon, lat]) => ({ lat, lon })));
      results.push({
        id: feature.id ? `${feature.id}/${index}` : undefined, type: 'way', geometry, holes,
        tags: { building: 'yes', height: height >= 1 ? height : undefined },
        tileHeight: true, minHeight: minHeight > 0 && minHeight < height ? minHeight : 0,
      });
    }
  }
  return results;
}

export async function fetchVectorFootprints(site) {
  if (Math.abs(site.lat) > 85.04) throw new Error('Location is outside the tile grid');
  if (!manifest) manifest = await request('https://tiles.openfreemap.org/planet', 'json');
  const zoom = Math.min(manifest.maxzoom, 14);
  const template = manifest.tiles[0];
  const size = 2 ** zoom;
  // Fetch only tiles touching the site study's radius. Tiles disclose an area, without the address string.
  const deltaLat = 125 / 111132;
  const deltaLon = 125 / (111320 * Math.cos(site.lat * radians));
  const [left, top] = tileCoordinate(site.lat + deltaLat, site.lon - deltaLon, zoom).map(Math.floor);
  const [right, bottom] = tileCoordinate(site.lat - deltaLat, site.lon + deltaLon, zoom).map(Math.floor);
  const positions = [];
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) positions.push({ x: (x + size) % size, y: clamp(y, 0, size - 1) });
  }
  const results = [];
  for (let i = 0; i < positions.length; i += 4) {
    const batch = await Promise.all(positions.slice(i, i + 4).map(async ({ x, y }) => {
      const url = template.replace('{z}', zoom).replace('{x}', x).replace('{y}', y);
      return decodeBuildingTile(await request(url, 'arrayBuffer'), x, y, zoom);
    }));
    results.push(...batch.flat());
  }
  // Buffered tiles can include copies of the same building. Keep the largest version of a shared feature ID.
  const unique = new Map();
  const area = ({ geometry }) => Math.abs(geometry.reduce((sum, point, index) => {
    const next = geometry[(index + 1) % geometry.length], origin = geometry[0];
    return sum + (point.lon - origin.lon) * (next.lat - origin.lat) - (next.lon - origin.lon) * (point.lat - origin.lat);
  }, 0));
  for (const building of results) {
    const key = building.id ?? building.geometry.map(({ lat, lon }) => `${lat.toFixed(7)},${lon.toFixed(7)}`).join('/');
    if (!unique.has(key) || area(building) > area(unique.get(key))) unique.set(key, building);
  }
  return [...unique.values()];
}
