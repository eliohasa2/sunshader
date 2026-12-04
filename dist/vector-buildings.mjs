import { PbfReader } from './vendor/pbf.mjs';
import { VectorTile } from './vendor/vector-tile.mjs';
import { clamp, radians } from './model.mjs?v=boundary';
import { closestOnLine, projectFromSite, streetStyles } from './streets.mjs?v=facade';

let manifest;
const tiles = new Map();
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

function crossesTileCut(ring, x, y, z, extent) {
  // OpenMapTiles clips the building layer with a four-pixel buffer on a 256px tile.
  const buffer = extent * 4 / 256;
  const limits = [-buffer, 0, extent, extent + buffer];
  const positions = ring.map(([lon, lat]) => {
    const [tx, ty] = tileCoordinate(lat, lon, z);
    return [(tx - x) * extent, (ty - y) * extent];
  });
  return positions.slice(1).some((end, index) => {
    const start = positions[index];
    return limits.some((limit) => start.some((value, axis) => Math.abs(value - limit) < 1.1
      && Math.abs(end[axis] - limit) < 1.1 && Math.abs(start[1 - axis] - end[1 - axis]) >= 2));
  });
}

export function decodeBuildingTile(buffer, x, y, z) {
  const layer = new VectorTile(new PbfReader(new Uint8Array(buffer))).layers.building;
  if (!layer) return [];
  const results = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    if (feature.type !== 3) continue;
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
        clipped: crossesTileCut(polygon[0], x, y, z, layer.extent),
        outlineOnly: Boolean(feature.properties.hide_3d),
      });
    }
  }
  return results;
}

function cachedTile(url) {
  if (!tiles.has(url)) {
    if (tiles.size >= 24) tiles.delete(tiles.keys().next().value);
    tiles.set(url, request(url, 'arrayBuffer').catch((error) => {
      tiles.delete(url);
      throw error;
    }));
  }
  return tiles.get(url);
}

function tileManifest() {
  if (!manifest) manifest = request('https://tiles.openfreemap.org/planet', 'json').catch((error) => {
    manifest = null;
    throw error;
  });
  return manifest;
}

async function vectorTiles(site, radius, decode, allowPartial = false) {
  if (Math.abs(site.lat) > 85.04) throw new Error('Location is outside the tile grid');
  const { maxzoom, tiles: templates } = await tileManifest();
  const zoom = Math.min(maxzoom, 14);
  const template = templates[0];
  const size = 2 ** zoom;
  // Fetch only tiles touching the site study's radius. Tiles disclose an area, without the address string.
  const deltaLat = radius / 111132;
  const deltaLon = radius / (111320 * Math.cos(site.lat * radians));
  const [left, top] = tileCoordinate(site.lat + deltaLat, site.lon - deltaLon, zoom).map(Math.floor);
  const [right, bottom] = tileCoordinate(site.lat - deltaLat, site.lon + deltaLon, zoom).map(Math.floor);
  const positions = [];
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) positions.push({ x: (x + size) % size, y: clamp(y, 0, size - 1) });
  }
  const results = [];
  let failed = 0;
  for (let i = 0; i < positions.length; i += 4) {
    const batch = await Promise.allSettled(positions.slice(i, i + 4).map(async ({ x, y }) => {
      const url = template.replace('{z}', zoom).replace('{x}', x).replace('{y}', y);
      return decode(await cachedTile(url), x, y, zoom);
    }));
    for (const entry of batch) {
      if (entry.status === 'fulfilled') results.push(...entry.value);
      else if (!allowPartial) throw entry.reason;
      else failed++;
    }
  }
  if (failed === positions.length) throw new Error('All map tiles failed');
  return { results, partial: failed > 0 };
}

export async function fetchVectorFootprints(site) {
  const { results } = await vectorTiles(site, 125, decodeBuildingTile);
  // Prefer a complete outline when buffered tiles repeat the same feature ID.
  const unique = new Map();
  const area = ({ geometry }) => Math.abs(geometry.reduce((sum, point, index) => {
    const next = geometry[(index + 1) % geometry.length], origin = geometry[0];
    return sum + (point.lon - origin.lon) * (next.lat - origin.lat) - (next.lon - origin.lon) * (point.lat - origin.lat);
  }, 0));
  for (const building of results) {
    const key = building.id ?? building.geometry.map(({ lat, lon }) => `${lat.toFixed(7)},${lon.toFixed(7)}`).join('/');
    const previous = unique.get(key);
    if (!previous || previous.clipped && !building.clipped
        || previous.clipped === building.clipped && area(building) > area(previous)) unique.set(key, building);
  }
  return [...unique.values()];
}

export function decodeStreetTile(buffer, x, y, z) {
  const { layers } = new VectorTile(new PbfReader(new Uint8Array(buffer)));
  const results = [];
  for (const [layer, labelsOnly] of [[layers.transportation, false], [layers.transportation_name, true]]) {
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      const properties = feature.properties;
      const rawKind = properties.class;
      const kind = rawKind === 'path' && properties.subclass === 'pedestrian' ? 'pedestrian' : rawKind;
      const name = String(properties.name ?? properties['name:latin'] ?? properties.ref ?? '').trim();
      if (feature.type !== 2 || !Object.hasOwn(streetStyles, kind) || properties.brunnel === 'tunnel'
          || properties.indoor === 1 || properties.indoor === true || labelsOnly && !name) continue;
      const { geometry } = feature.toGeoJSON(x, y, z);
      const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;
      for (const coordinates of lines) {
        if (coordinates.length >= 2) results.push({ coordinates, kind, name, labelsOnly, bridge: properties.brunnel === 'bridge' });
      }
    }
  }
  return results;
}

export async function fetchVectorStreets(site) {
  const radius = 240;
  const { results, partial } = await vectorTiles(site, radius, decodeStreetTile, true);
  const unique = new Map();
  for (const entry of results) {
    const points = entry.coordinates.map(([lon, lat]) => projectFromSite(site, lon, lat));
    if (points.some((point) => point.some((value) => !Number.isFinite(value)))) continue;
    const closest = closestOnLine([0, 0], points);
    if (!closest || closest.distance > radius) continue;
    const order = points.map((point) => point.map((value) => value.toFixed(1)).join(',')).join('/');
    const reverse = order.split('/').reverse().join('/');
    const key = `${entry.kind}:${entry.labelsOnly}:${entry.bridge}:${entry.name}:${order < reverse ? order : reverse}`;
    if (unique.has(key)) continue;
    const { kind, name, labelsOnly, bridge } = entry;
    unique.set(key, { points, kind, name, labelsOnly, bridge, distance: closest.distance });
  }
  return { streets: [...unique.values()].sort((a, b) => a.distance - b.distance).slice(0, 500), partial };
}
