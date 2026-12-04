export const radians = Math.PI / 180;
export const directions = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];
export const defaultSpace = { facing: 225, floor: 2, width: 4.8, depth: 2.2, kind: 'balcony', cover: false };
const dayMillis = 86_400_000;
const minuteMillis = 60_000;
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
export const shift = (point, direction, distance) => [point[0] + direction[0] * distance, point[1] + direction[1] * distance];
export const bearingVector = (bearing) => [Math.sin(bearing * radians), -Math.cos(bearing * radians)];
export const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
export const dateKey = (date) => date.toISOString().slice(0, 10);
export const dateAt = (year, month, day) => new Date(Date.UTC(year, month, day));
export const addDays = (date, days) => new Date(date.getTime() + days * dayMillis);
export const clockText = (minutes) => {
  const minute = (Math.round(minutes) % 1440 + 1440) % 1440;
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
};

// Julian-century solar coordinates and equation of time, following the NOAA/Meeus method.
export function sunPosition(timestamp, latitude, longitude) {
  const century = (timestamp / dayMillis + 2440587.5 - 2451545) / 36525;
  const meanLongitude = (280.46646 + century * (36000.76983 + century * 0.0003032)) % 360;
  const anomaly = (357.52911 + century * (35999.05029 - 0.0001537 * century)) * radians;
  const eccentricity = 0.016708634 - century * (0.000042037 + 0.0000001267 * century);
  const center = Math.sin(anomaly) * (1.914602 - century * (0.004817 + 0.000014 * century))
    + Math.sin(2 * anomaly) * (0.019993 - 0.000101 * century) + Math.sin(3 * anomaly) * 0.000289;
  const omega = (125.04 - 1934.136 * century) * radians;
  const apparentLongitude = (meanLongitude + center - 0.00569 - 0.00478 * Math.sin(omega)) * radians;
  const obliquity = (23 + (26 + (21.448 - century * (46.815 + century * (0.00059 - century * 0.001813))) / 60) / 60
    + 0.00256 * Math.cos(omega)) * radians;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(apparentLongitude));
  const mean = meanLongitude * radians;
  const y = Math.tan(obliquity / 2) ** 2;
  const equation = 4 / radians * (y * Math.sin(2 * mean) - 2 * eccentricity * Math.sin(anomaly)
    + 4 * eccentricity * y * Math.sin(anomaly) * Math.cos(2 * mean)
    - y * y * Math.sin(4 * mean) / 2 - 1.25 * eccentricity ** 2 * Math.sin(2 * anomaly));
  const utcMinutes = (timestamp % dayMillis + dayMillis) % dayMillis / minuteMillis;
  const solarMinutes = ((utcMinutes + equation + 4 * longitude) % 1440 + 1440) % 1440;
  const hourAngle = (solarMinutes / 4 - 180) * radians;
  const lat = latitude * radians;
  const elevation = Math.asin(clamp(Math.sin(lat) * Math.sin(declination)
    + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle), -1, 1)) / radians;
  const azimuth = (Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(lat)
    - Math.tan(declination) * Math.cos(lat)) / radians + 180) % 360;
  return { elevation, azimuth };
}

const formatters = new Map();
function localParts(timestamp, timezone) {
  if (!formatters.has(timezone)) {
    formatters.set(timezone, new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }));
  }
  return Object.fromEntries(formatters.get(timezone).formatToParts(timestamp)
    .filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, Number(value)]));
}

export function dayClock(date, timezone) {
  const midnight = date.getTime();
  const offsets = [...new Set([-12, 0, 12, 24, 36].map((hours) => {
    const probe = midnight + hours * 60 * minuteMillis;
    const parts = localParts(probe, timezone);
    return (Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - probe) / minuteMillis;
  }))].sort((a, b) => b - a);
  const instant = (minute) => {
    const wall = midnight + minute * minuteMillis;
    if (offsets.length === 1) return wall - offsets[0] * minuteMillis;
    for (const offset of offsets) {
      const candidate = wall - offset * minuteMillis;
      const parts = localParts(candidate, timezone);
      if (Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) === wall) return candidate;
    }
    return null;
  };
  return { instant, localMinute(timestamp) {
    const parts = localParts(timestamp, timezone);
    return parts.hour * 60 + parts.minute;
  } };
}

export function pointInPolygon(point, vertices) {
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const [x, y] = vertices[i];
    const [px, py] = vertices[j];
    if ((y > point[1]) !== (py > point[1]) && point[0] < (px - x) * (point[1] - y) / (py - y) + x) inside = !inside;
  }
  return inside;
}
export function pointInBuilding(point, building) {
  return pointInPolygon(point, building.polygon) && !(building.holes ?? []).some((hole) => pointInPolygon(point, hole));
}

const delta = (a, b) => [a[0] - b[0], a[1] - b[1]];
function closestPoint(point, a, b) {
  const segment = delta(b, a);
  return shift(a, segment, clamp(dot(delta(point, a), segment) / (dot(segment, segment) || 1), 0, 1));
}
export function distanceToPolygon(point, vertices) {
  if (pointInPolygon(point, vertices)) return 0;
  return Math.min(...vertices.map((vertex, i) => Math.hypot(...delta(point, closestPoint(point, vertex, vertices[(i + 1) % vertices.length])))));
}

function intersections(point, vector, vertices) {
  const result = [];
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const edge = delta(vertices[(i + 1) % vertices.length], a);
    const denominator = cross(vector, edge);
    if (Math.abs(denominator) < 1e-8) continue;
    const toEdge = delta(a, point);
    const alongEdge = cross(toEdge, vector) / denominator;
    if (alongEdge < 0 || alongEdge > 1) continue;
    result.push(cross(toEdge, edge) / denominator);
  }
  return result;
}

function facadeAnchor(polygon, direction) {
  let best = null;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const edge = delta(b, a);
    const length = Math.hypot(...edge);
    if (length < .3) continue;
    const middle = shift(a, edge, .5);
    let normal = [-edge[1] / length, edge[0] / length];
    if (pointInPolygon(shift(middle, normal, .1), polygon)) normal = [-normal[0], -normal[1]];
    const alignment = dot(normal, direction);
    if (alignment <= 0) continue;
    const score = alignment * 40 - Math.hypot(...middle) * .15 + Math.min(length, 15) * .4;
    if (!best || score > best.score) best = { middle, normal, score };
  }
  return best ?? { middle: [0, 0], normal: direction };
}

export function spaceGeometry(buildings, space) {
  const desired = bearingVector(space.facing);
  const host = buildings.find((building) => building.host);
  const facade = host ? facadeAnchor(host.polygon, desired) : { middle: [0, 0], normal: desired };
  // Use the nearest mapped facade after choosing the user's compass orientation.
  const facing = facade.normal;
  const across = [-facing[1], facing[0]];
  const anchor = shift(facade.middle, facing, .12);
  const height = space.floor * 3 + .28;
  const point = (column, row) => shift(shift(anchor, across, (column - .5) * space.width), facing, row * space.depth);
  const corners = [point(0, 0), point(1, 0), point(1, 1), point(0, 1)];
  const zones = Array.from({ length: 6 }, (_, index) => point((index % 3 + .5) / 3, index < 3 ? .23 : .78));
  return { host, facing, across, anchor, height, point, corners, zones, center: point(.5, .5) };
}

export function receivesSun(point, height, solar, buildings, geometry, space) {
  if (solar.elevation <= 0) return false;
  const ray = bearingVector(solar.azimuth);
  const outwardSpeed = dot(ray, geometry.facing);
  const rise = Math.tan(solar.elevation * radians);
  if (space.kind === 'window' && dot(ray, bearingVector(space.facing)) <= 0) return false;
  if (space.cover) {
    const atCover = shift(point, ray, 2.5 / rise);
    const fromAnchor = delta(atCover, geometry.anchor);
    const across = dot(fromAnchor, geometry.across);
    const outward = dot(fromAnchor, geometry.facing);
    if (Math.abs(across) <= space.width / 2 && outward >= 0 && outward <= space.depth) return false;
    if (outwardSpeed < 0 && !geometry.host && outward < 0) return false;
  }
  return !buildings.some((building) => {
    const reach = (building.height - height) / rise;
    if (reach <= .04) return false;
    const first = Math.max(.025, ((building.minHeight ?? 0) - height) / rise);
    if (first >= reach) return false;
    if (pointInBuilding(shift(point, ray, first), building)) return true;
    return [building.polygon, ...(building.holes ?? [])].some((ring) =>
      intersections(point, ray, ring).some((distance) => distance > first && distance < reach));
  });
}

export function studyDay(date, site, space, geometry) {
  const clock = dayClock(date, site.timezone);
  const centerHeight = geometry.height + .35;
  const points = [geometry.center, ...geometry.zones];
  const totals = points.map(() => 0);
  const path = [];
  let sunrise = null;
  let sunset = null;
  let previousElevation;
  const start = clock.instant(0) ?? clock.instant(60) ?? clock.instant(120);
  const end = clock.instant(1440) ?? clock.instant(1500) ?? clock.instant(1560);
  for (let timestamp = start; start != null && end != null && timestamp <= end; timestamp += 5 * minuteMillis) {
    const solar = sunPosition(timestamp, site.lat, site.lon);
    if (previousElevation !== undefined && (previousElevation >= -.833) !== (solar.elevation >= -.833)) {
      const fraction = (-.833 - previousElevation) / (solar.elevation - previousElevation);
      const crossing = clock.localMinute(timestamp - (1 - fraction) * 5 * minuteMillis);
      if (solar.elevation > previousElevation) sunrise = crossing;
      else sunset = crossing;
    }
    if (timestamp === end) break;
    previousElevation = solar.elevation;
    const minute = clock.localMinute(timestamp);
    const centerLit = receivesSun(points[0], centerHeight, solar, site.buildings, geometry, space);
    path.push({ minute, ...solar, lit: centerLit });
    if (centerLit) totals[0] += 5;
    for (let i = 1; i < points.length; i++) {
      if (receivesSun(points[i], centerHeight, solar, site.buildings, geometry, space)) totals[i] += 5;
    }
  }
  path.sort((a, b) => a.minute - b.minute);
  const polar = sunrise != null || sunset != null ? '—' : path.length && path.every(({ elevation }) => elevation >= -.833) ? 'All day'
    : path.length && path.every(({ elevation }) => elevation < -.833) ? 'Below horizon' : '—';
  return { clock, path, sunrise, sunset, polar, totals };
}

const sampleBuildings = [
  { polygon: rect(-7, -5, 14, 11), height: 11, host: true, heightSource: 'sample' },
  { polygon: rect(-23, -10, 10, 13), height: 8, heightSource: 'sample' },
  { polygon: rect(13, -17, 10, 14), height: 8.5, heightSource: 'sample' },
  { polygon: rect(16, 5, 8, 11), height: 6, heightSource: 'sample' },
  { polygon: rect(-25, 16, 12, 8), height: 7, heightSource: 'sample' },
  { polygon: rect(-5, -24, 9, 7), height: 7.5, heightSource: 'sample' },
];
export const sampleSite = {
  name: 'Stockholm balcony', subtitle: 'Stockholm, Sweden', lat: 59.3293, lon: 18.0686,
  timezone: 'Europe/Stockholm', timezoneSource: 'sample', buildings: sampleBuildings, sample: true,
  climate: { annualLow: -13, monthlyLows: [-11, -11, -6, -2, 4, 9, 13, 11, 6, 2, -3, -8], monthlyConditions: [0, 1, 5, 11, 17, 21, 23, 22, 16, 10, 5, 1].map((daytime) => ({ daytime, hotDay: daytime + 4, showers: .25 })) },
};

const catalog = [
  { id: 'lavender', name: 'English lavender', type: 'sun', min: 6, ideal: 8, cold: -15, frost: 2, days: [15, 26], habitat: 'dry', pot: .32, note: 'Use sharply draining mix and keep the crown dry.' },
  { id: 'rosemary', name: 'Rosemary', type: 'sun', min: 6, ideal: 8, cold: -7, frost: 4, days: [19, 30], habitat: 'dry', pot: .32, note: 'Give it a warm, bright spot with excellent drainage.' },
  { id: 'basil', name: 'Basil', type: 'sun', min: 5, ideal: 7, cold: null, frost: 10, days: [22, 30], pot: .24, note: 'Keep its pot warm, sheltered and evenly watered.' },
  { id: 'sage', name: 'Common sage', type: 'sun', min: 5, ideal: 7, cold: -17, frost: 2, days: [17, 26], habitat: 'dry', pot: .30, note: 'Use a roomy pot with quick-draining compost.' },
  { id: 'mint', name: 'Spearmint', type: 'part', min: 2.5, ideal: 4, cold: -22, frost: 1, days: [14, 24], habitat: 'moist', pot: .27, note: 'Keep it in its own pot so runners stay contained.' },
  { id: 'parsley', name: 'Flat-leaf parsley', type: 'part', min: 3, ideal: 5.5, cold: null, frost: 1, days: [13, 23], habitat: 'moist', pot: .23, note: 'Water regularly and leave room for a deep root run.' },
  { id: 'chives', name: 'Chives', type: 'part', min: 3.5, ideal: 6, cold: -25, frost: 0, days: [12, 23], pot: .24, note: 'Snip leaves from the outside so the clump can regrow.' },
  { id: 'fern', name: 'Lady fern', type: 'shade', min: 0, ideal: 1, max: 3.5, cold: -25, frost: 1, days: [13, 23], habitat: 'moist', pot: .34, note: 'Pick a sheltered spot and keep the mix slightly moist.' },
  { id: 'hosta', name: 'Compact hosta', type: 'shade', min: 0, ideal: 1.5, max: 4, cold: -25, frost: 2, days: [15, 25], habitat: 'moist', pot: .38, note: 'Give its leaves room to spread in a wide pot.' },
  { id: 'kale', name: 'Dwarf kale', type: 'part', min: 3.5, ideal: 5.5, cold: null, frost: -2, days: [8, 18], pot: .31, note: 'Choose a compact cultivar and plant a small start.' },
  { id: 'peas', name: 'Dwarf snap peas', type: 'part', min: 4, ideal: 6, cold: null, frost: 0, days: [8, 18], pot: .27, note: 'Use a compact variety with a short support.' },
  { id: 'lemongrass', name: 'Lemongrass', type: 'sun', min: 5, ideal: 8, cold: null, frost: 14, days: [24, 33], habitat: 'moist', pot: .37, note: 'Choose a warm, sunny position and a roomy container.' },
  { id: 'aloe', name: 'Aloe vera', type: 'sun', min: 5, ideal: 7, cold: null, frost: 8, days: [24, 34], habitat: 'dry', pot: .30, note: 'Use a gritty mix and shelter the pot from prolonged rain.' },
];

export const plantCatalog = Object.fromEntries(catalog.map((plant) => [plant.id, plant]));
export const lightClass = (hours) => hours >= 6 ? 'sun' : hours >= 3 ? 'part' : 'shade';
export const lightText = { sun: 'Full sun', part: 'Part sun', shade: 'Shade' };

// A historic planting window looks forward after the chosen date and works in either hemisphere.
export function conditionsFor(climate, date) {
  const month = date.getUTCMonth();
  const season = climate?.monthlyConditions?.[month];
  const year = 2000; // A common reference leap year keeps month/day alignment across historic years.
  const ordinal = (month, day) => (Date.UTC(year, month, day) - Date.UTC(year, 0, 1)) / dayMillis;
  const studied = ordinal(month, date.getUTCDate());
  const records = climate?.records?.filter(({ month, day }) => {
    const offset = (ordinal(month, day) - studied + 366 + 7) % 366 - 7;
    return offset <= 22;
  }) ?? [];
  const weather = records.length >= 15 ? summarizeConditions(records) : season;
  const nights = weather?.nights ?? climate?.monthlyLows?.[month] ?? null;
  return { nights, daytime: weather?.daytime ?? null, hotDay: weather?.hotDay ?? null, showers: weather?.showers ?? null };
}

export function summarizeConditions(records) {
  const percentile = (field, fraction) => {
    const values = records.map((record) => record[field]).filter(Number.isFinite).sort((a, b) => a - b);
    return values.length ? values[Math.floor((values.length - 1) * fraction)] : null;
  };
  const rain = records.map(({ rain }) => rain).filter(Number.isFinite);
  return { nights: percentile('low', .17), daytime: percentile('high', .5), hotDay: percentile('high', .85),
    showers: rain.length ? rain.filter((value) => value >= 3).length / rain.length : null };
}

export function recommendPlants(totals, climate, date, space) {
  const { nights, daytime, hotDay, showers } = conditionsFor(climate, date);
  const cellSize = Math.min(space.width / 3, space.depth / 2);
  return catalog.map((plant) => {
    const options = totals.slice(1).map((minutes, index) => {
      const hours = minutes / 60;
      const penalty = Math.max(0, plant.min - hours, hours - (plant.max ?? 24));
      return { index, hours, penalty, score: -3.2 * penalty - Math.abs(plant.ideal - clamp(hours, 0, 10)) * .18 };
    }).sort((a, b) => b.score - a.score);
    const [dayMin, dayMax] = plant.days;
    const coldNight = nights == null ? 0 : Math.max(0, plant.frost - nights);
    const coolDay = daytime == null ? 0 : Math.max(0, dayMin - daytime);
    const hotStress = hotDay == null ? 0 : Math.max(0, hotDay - dayMax - 5);
    const daytimePenalty = daytime == null ? 0 : Math.abs(daytime - (dayMin + dayMax) / 2) * .14;
    const habitatPenalty = showers == null ? 0 : plant.habitat === 'moist' ? Math.max(0, .22 - showers) * 2
      : plant.habitat === 'dry' ? Math.max(0, showers - .22) * 2.5 : 0;
    const seasonal = coldNight > 0 || coolDay > 4 || hotStress > 3;
    const overwinter = plant.cold != null && Number.isFinite(climate?.annualLow) && climate.annualLow < plant.cold + 4;
    const fits = cellSize >= plant.pot;
    const bestLight = options[0];
    const suitable = fits && !seasonal && Boolean(bestLight && bestLight.penalty <= .25);
    const climateNote = coldNight > 0 ? 'Wait for warmer nights' : hotStress > 3 ? 'Wait for cooler weather'
      : coolDay > 4 ? 'Wait for warmer days' : overwinter ? 'Give the pot winter protection' : '';
    const score = (bestLight?.score ?? -100) - coldNight * .8 - coolDay * .4 - hotStress * .65 - daytimePenalty
      - habitatPenalty - (overwinter ? .35 : 0) - (fits ? 0 : 6);
    return { ...plant, options, seasonal, overwinter, fits, suitable, climateNote, score };
  }).sort((a, b) => Number(b.suitable) - Number(a.suitable) || b.score - a.score);
}
