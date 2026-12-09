import { distanceToPolygon, pointInBuilding, summarizeConditions } from './model.mjs?v=seasons';
import { overpassStreets, projectFromSite, streetStudyRadius } from './streets.mjs?v=geocoder-resilient';
import { fetchVectorFootprints, fetchVectorStreets } from './vector-buildings.mjs?v=geocoder-resilient';

const geocoder = 'https://photon.komoot.io/api/';
const nominatimGeocoder = 'https://nominatim.openstreetmap.org/search';
const overpassEndpoints = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const searchCache = new Map();
const locationCache = new Map();
let photonRetiredUntil = 0;

async function json(url, params, timeout = 9000, referrerPolicy = 'no-referrer') {
  const request = new URL(url);
  request.search = new URLSearchParams(params);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(request, { signal: controller.signal, credentials: 'omit', referrerPolicy });
    if (!response.ok) throw new Error(`Provider returned ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function photonMatches(result) {
  const unique = new Map();
  for (const feature of result.features ?? []) {
    const [lon, lat] = feature?.geometry?.coordinates ?? [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const p = feature.properties;
    if (!p) continue;
    const address = [p.street, p.housenumber].filter(Boolean).join(' ');
    const name = address || p.name || p.city || p.county;
    if (!name) continue;
    const locality = p.city || p.town || p.district || p.county;
    const subtitle = [...new Set([p.postcode, locality, p.country].filter((part) => part && part !== name))].join(', ');
    const locator = p.housenumber ? 'Address match' : 'Approximate location';
    const label = `${name}${subtitle ? `, ${subtitle}` : ''}`;
    if (!unique.has(label)) unique.set(label, { name, subtitle, lat, lon, locator, street: p.street ?? null, osmId: p.osm_id, osmType: p.osm_type });
  }
  return [...unique.values()];
}

function nominatimMatches(result) {
  const rows = Array.isArray(result) ? result : result?.features ?? [];
  const unique = new Map();
  for (const row of rows) {
    const p = row?.properties ?? row;
    if (!p) continue;
    const [lon, lat] = row?.geometry?.coordinates ?? [Number(p.lon), Number(p.lat)];
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const address = p.address ?? {};
    const name = [address.road ?? address.street, address.house_number].filter(Boolean).join(' ')
      || p.name || address.city || address.town || address.village;
    if (!name) continue;
    const locality = address.city || address.town || address.village || address.suburb || address.county;
    const subtitle = [...new Set([address.postcode, locality, address.country].filter((part) => part && part !== name))].join(', ');
    const locator = address.house_number ? 'Address match' : 'Approximate location';
    const label = `${name}${subtitle ? `, ${subtitle}` : ''}`;
    if (!unique.has(label)) unique.set(label, {
      name, subtitle, lat, lon, locator, street: address.road ?? address.street ?? null,
      osmId: p.osm_id, osmType: String(p.osm_type ?? 'N').charAt(0).toUpperCase(),
    });
  }
  return [...unique.values()];
}

export async function searchAddress(query) {
  const coordinate = query.match(/^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/);
  if (coordinate) {
    const lat = Number(coordinate[1]), lon = Number(coordinate[2]);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new RangeError('Latitude must be within ±90° and longitude within ±180°.');
    const name = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    return [{ name, subtitle: 'Pinned coordinates', lat, lon, locator: 'Coordinates' }];
  }
  if (searchCache.has(query)) return searchCache.get(query);
  let matches;
  if (Date.now() < photonRetiredUntil) {
    matches = await lookupNominatim(query);
  } else {
    try {
      matches = photonMatches(await json(geocoder, { q: query, limit: 6 }, 3000));
    } catch {
      // The public Photon instance is a demo service without an availability guarantee.
      // Retire it for a few minutes and pick up the same OpenStreetMap data from Nominatim.
      photonRetiredUntil = Date.now() + 300000;
      matches = await lookupNominatim(query);
    }
  }
  searchCache.set(query, matches);
  return matches;
}

async function lookupNominatim(query) {
  const params = { q: query, format: 'jsonv2', limit: 6, addressdetails: 1 };
  try {
    return nominatimMatches(await json(nominatimGeocoder, params, 7000, 'origin'));
  } catch (error) {
    if (/Provider returned 4/.test(error.message)) throw error; // Refused or rate limited: retrying will not help.
    await new Promise((resolve) => setTimeout(resolve, 1000)); // One retry covers transient network failures.
    return nominatimMatches(await json(nominatimGeocoder, params, 7000, 'origin'));
  }
}

function footprintHeight(tags) {
  const stated = String(tags.height ?? '').trim().match(/^([\d.,]+)\s*(m|ft|feet|')?$/i);
  if (stated) {
    const height = Number(stated[1].replace(',', '.')) * (stated[2] && stated[2].toLowerCase() !== 'm' ? .3048 : 1);
    if (height >= 1 && height <= 900) return [height, 'height tag'];
  }
  const levels = Number(tags['building:levels']);
  if (levels > 0 && levels <= 300) return [levels * 3, 'level estimate'];
  return [9, 'assumed height'];
}

function joinRings(segments) {
  const close = (a, b) => a.lat === b.lat && a.lon === b.lon;
  const pending = segments.filter((segment) => segment?.length > 1).map((segment) => [...segment]);
  const rings = [];
  while (pending.length) {
    const chain = pending.pop();
    while (!close(chain[0], chain.at(-1))) {
      const index = pending.findIndex((line) => close(line[0], chain.at(-1)) || close(line.at(-1), chain.at(-1)));
      if (index < 0) break;
      const [next] = pending.splice(index, 1);
      if (!close(next[0], chain.at(-1))) next.reverse();
      chain.push(...next.slice(1));
    }
    if (chain.length > 3 && close(chain[0], chain.at(-1))) rings.push(chain);
  }
  return rings;
}

export function toBuildings(elements, site) {
  const projected = ({ lon, lat }) => projectFromSite(site, lon, lat);
  const memberWays = new Set(elements.filter((element) => element.type === 'relation')
    .flatMap((element) => (element.members ?? []).filter(({ type, role }) => type === 'way' && (role === 'outer' || role === 'inner')).map(({ ref }) => ref)));
  const footprints = [];
  for (const element of elements) {
    if (!element.tags?.building || element.tags.building === 'no' || element.type === 'way' && memberWays.has(element.id)) continue;
    const rings = element.type === 'relation' ? joinRings((element.members ?? [])
      .filter(({ role }) => role === 'outer' || role === '').map(({ geometry }) => geometry)) : joinRings([element.geometry]);
    const inner = element.holes ?? (element.type === 'relation' ? joinRings((element.members ?? [])
      .filter(({ role }) => role === 'inner').map(({ geometry }) => geometry)) : []);
    for (const ring of rings) {
      const polygon = ring.slice(0, -1).map(projected);
      if (!polygon.every((point) => point.every(Number.isFinite))) continue;
      const distance = distanceToPolygon([0, 0], polygon);
      if (distance > 128) continue;
      const [height, heightSource] = footprintHeight(element.tags);
      const holes = inner.map((hole) => hole.slice(0, -1).map(projected))
        .filter((hole) => hole.length >= 3 && distanceToPolygon(hole[0], polygon) === 0);
      footprints.push({ polygon, holes, height, heightSource: element.tileHeight && heightSource !== 'assumed height' ? 'tile estimate' : heightSource,
        minHeight: element.minHeight ?? 0, distance, id: element.id, type: element.type,
        clipped: element.clipped === true, outlineOnly: element.outlineOnly === true });
    }
  }
  // The footprint remains suitable for balcony placement when the 3D tiles mark it as a parent outline.
  const outlines = footprints.filter(({ outlineOnly, clipped }) => outlineOnly && !clipped);
  const surface = footprints.filter((item) => item.outlineOnly || !outlines.some((outline) => outline !== item
    && item.polygon.every((point) => distanceToPolygon(point, outline.polygon) <= .55)));
  surface.sort((a, b) => a.distance - b.distance || Number(a.clipped) - Number(b.clipped));
  const building = surface.find(({ id, type, distance }) => id === site.osmId && type[0].toUpperCase() === site.osmType && distance < 45)
    ?? surface.find((building) => pointInBuilding([0, 0], building))
    ?? surface.find(({ distance }) => distance < 24);
  if (building) {
    building.host = true;
    building.assignment = building.distance < .01 ? 'At the address pin' : 'Nearest mapped facade';
  }
  return surface.slice(0, 120);
}

async function overpassElements(data) {
  for (const [index, endpoint] of overpassEndpoints.entries()) {
    try {
      const result = await json(endpoint, { data }, index === 0 ? 9000 : 8000);
      if (!Array.isArray(result.elements) || result.remark) throw new Error('Incomplete Overpass response');
      return result.elements;
    } catch (error) {
      if (index === overpassEndpoints.length - 1) throw error;
    }
  }
  throw new Error('No Overpass endpoint configured');
}

async function fetchOverpass(site) {
  const data = `[out:json][timeout:12];(way["building"](around:120,${site.lat},${site.lon});relation["building"](around:120,${site.lat},${site.lon}););out geom;`;
  return { footprints: toBuildings(await overpassElements(data), site), provider: 'OpenStreetMap via Overpass', outlinesCorrected: true };
}

export async function fetchStreetCoverage(site) {
  let tiles;
  try {
    tiles = await fetchVectorStreets(site);
  } catch { /* The raw map can still supply local road geometry. */ }
  const hasTileRoads = tiles?.streets.some(({ labelsOnly }) => !labelsOnly);
  if (!tiles || tiles.partial || !hasTileRoads) {
    try {
      const data = `[out:json][timeout:7];way["highway"](around:${streetStudyRadius},${site.lat},${site.lon});out geom;`;
      const streets = overpassStreets(site, await overpassElements(data));
      if (streets.length || !tiles?.streets.length) {
        return { streets, streetsUnavailable: false, streetsPartial: false, streetProvider: 'OpenStreetMap via Overpass' };
      }
    } catch { /* Keep any tiles that succeeded and allow the user to retry. */ }
  }
  return { streets: tiles?.streets ?? [], streetsUnavailable: !tiles || !hasTileRoads && !tiles.streets.length,
    streetsPartial: Boolean(tiles?.partial || tiles?.streets.length && !hasTileRoads), streetProvider: tiles ? 'OpenFreeMap' : null };
}

async function fetchBuildings(site) {
  let footprints;
  try {
    footprints = toBuildings(await fetchVectorFootprints(site), site);
  } catch { /* Raw footprints can cover locations outside the tile grid. */ }
  if (!footprints?.length) return fetchOverpass(site);
  const host = footprints.find(({ host }) => host);
  const nearCut = footprints.some(({ clipped, distance }) => clipped && distance < 30);
  const touchesHost = host && footprints.some((item) => item !== host && item.distance < 30
    && item.polygon.some((point) => distanceToPolygon(point, host.polygon) < .45)
    && host.polygon.some((point) => distanceToPolygon(point, item.polygon) < .45));
  if (nearCut || touchesHost && !host.outlineOnly) {
    try {
      const complete = await fetchOverpass(site);
      if (complete.footprints.some(({ host }) => host)) return complete;
    } catch { /* Keep complete tile outlines available while raw building data is offline. */ }
  }
  return { footprints, provider: 'OpenFreeMap', outlinesCorrected: Boolean(nearCut || host?.outlineOnly) };
}

function quantile(values, fraction) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) * fraction)] : null;
}

export function summarizeClimate(data) {
  const months = Array.from({ length: 12 }, () => []);
  const yearLows = new Map();
  const records = [];
  data.time.forEach((day, i) => {
    const temp = data.temperature_2m_min?.[i];
    if (!Number.isFinite(temp)) return;
    const month = Number(day.slice(5, 7)) - 1;
    const year = day.slice(0, 4);
    if (!months[month]) return;
    months[month].push(temp);
    records.push({ month, day: Number(day.slice(8, 10)), low: temp, high: data.temperature_2m_max?.[i], rain: data.precipitation_sum?.[i] });
    yearLows.set(year, Math.min(yearLows.get(year) ?? Infinity, temp));
  });
  if (months.flat().length < 300) return null;
  return { annualLow: quantile([...yearLows.values()], .5), monthlyLows: months.map((values) => quantile(values, .15)),
    monthlyConditions: months.map((_, month) => summarizeConditions(records.filter((record) => record.month === month))), records };
}

function validTimezone(timezone) {
  try {
    if (!timezone) return null;
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    return timezone;
  } catch { return null; }
}

async function fetchClimate(site) {
  const year = new Date().getUTCFullYear();
  const params = { latitude: site.lat, longitude: site.lon, timezone: 'auto' };
  let archived;
  try {
    const weather = await json('https://archive-api.open-meteo.com/v1/archive', {
      ...params, start_date: `${year - 3}-01-01`, end_date: `${year - 1}-12-31`, daily: 'temperature_2m_min,temperature_2m_max,precipitation_sum',
    });
    archived = { climate: weather.daily?.time ? summarizeClimate(weather.daily) : null, timezone: validTimezone(weather.timezone), elevation: weather.elevation, climateYears: `${year - 3}–${year - 1}` };
    if (archived.timezone) return archived;
  } catch { /* The forecast service can still supply a timezone. */ }
  try {
    const weather = await json('https://api.open-meteo.com/v1/forecast', { ...params, current: 'temperature_2m' }, 5500);
    return { climate: null, climateYears: null, ...archived, timezone: validTimezone(weather.timezone), elevation: archived?.elevation ?? weather.elevation };
  } catch (error) {
    if (archived) return archived;
    throw error;
  }
}

export async function enrichLocation(site) {
  const key = `${site.lat},${site.lon},${site.osmType ?? ''},${site.osmId ?? ''}`;
  if (locationCache.has(key)) return { ...site, ...locationCache.get(key) };
  const [buildings, weather, streetData] = await Promise.allSettled([fetchBuildings(site), fetchClimate(site), fetchStreetCoverage(site)]);
  const result = {
    buildings: buildings.value?.footprints ?? [],
    outlinesCorrected: buildings.value?.outlinesCorrected ?? false,
    buildingProvider: buildings.value?.provider,
    ...(streetData.value ?? { streets: [], streetsUnavailable: true, streetsPartial: false, streetProvider: null }),
    buildingsUnavailable: buildings.status === 'rejected',
    climate: weather.value?.climate ?? null,
    climateYears: weather.value?.climateYears,
    timezone: weather.value?.timezone ?? 'UTC',
    timezoneSource: weather.value?.timezone ? 'Open-Meteo' : 'fallback',
    elevation: Number.isFinite(weather.value?.elevation) ? weather.value.elevation : null,
  };
  if (!result.buildingsUnavailable && !result.streetsUnavailable && !result.streetsPartial && !result.buildings.some(({ host, clipped }) => host && clipped) && result.climate && result.timezoneSource !== 'fallback') locationCache.set(key, result);
  return { ...site, ...result };
}
