export const radians = Math.PI / 180;
export const directions = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];
export const defaultSpace = { floor: null, width: 2.5, depth: 1.5, cover: false };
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
export function distanceToRing(point, vertices) {
  let nearest = Infinity;
  for (const [index, vertex] of vertices.entries()) {
    const next = vertices[(index + 1) % vertices.length];
    nearest = Math.min(nearest, Math.hypot(...delta(point, closestPoint(point, vertex, next))));
  }
  return nearest;
}
export function distanceToPolygon(point, vertices) {
  return pointInPolygon(point, vertices) ? 0 : distanceToRing(point, vertices);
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

function simplifyFacadeRing(ring) {
  return ring.filter((point, index) => {
    const previous = ring[(index + ring.length - 1) % ring.length];
    const next = ring[(index + 1) % ring.length];
    const along = delta(point, previous), outgoing = delta(next, point), span = delta(next, previous);
    const length = Math.hypot(...span);
    if (!length || !Math.hypot(...along) || !Math.hypot(...outgoing)) return true;
    return dot(along, outgoing) <= 0 || Math.abs(cross(along, span)) / length > .16
      || dot(along, outgoing) / (Math.hypot(...along) * Math.hypot(...outgoing)) < .996;
  });
}

export function buildingFacades(building) {
  if (!building) return [];
  return [building.polygon, ...(building.holes ?? [])].flatMap((ring, ringIndex) => {
    const simplified = simplifyFacadeRing(ring);
    const vertices = simplified.length >= 3 ? simplified : ring;
    const winding = Math.sign(vertices.reduce((sum, point, index) => sum + cross(point, vertices[(index + 1) % vertices.length]), 0));
    if (!winding) return [];
    const orientation = winding * (ringIndex === 0 ? 1 : -1);
    return vertices.flatMap((start, index) => {
      const end = vertices[(index + 1) % vertices.length];
      const edge = delta(end, start);
      const length = Math.hypot(...edge);
      if (length < .3) return [];
      const tangent = edge.map((component) => component / length);
      const normal = [tangent[1] * orientation, -tangent[0] * orientation];
      const bearing = (Math.atan2(normal[0], -normal[1]) / radians + 360) % 360;
      return [{ id: `${ringIndex}:${index}`, start, end, length, tangent, normal, bearing, courtyard: ringIndex > 0 }];
    });
  });
}

function facadeOffset(facade, offset, width) {
  const margin = width / (2 * facade.length);
  return clamp(offset, margin, 1 - margin);
}

export function nearestFacade(facades, point, width, tolerance = Infinity) {
  let nearest = null;
  for (const facade of facades) {
    if (width > facade.length + .0001) continue;
    const fraction = dot(delta(point, facade.start), facade.tangent) / facade.length;
    const offset = facadeOffset(facade, fraction, width);
    const anchor = shift(facade.start, facade.tangent, offset * facade.length);
    const distance = Math.hypot(...delta(point, anchor));
    if (distance <= tolerance && (!nearest || distance < nearest.distance)) nearest = { facadeId: facade.id, offset, distance };
  }
  return nearest;
}

export function balconyFootprint(building, space, placement) {
  if (!placement || !building || placement.buildingId !== building.id) return null;
  const facade = buildingFacades(building).find(({ id }) => id === placement.facadeId);
  if (!facade || facade.length < space.width || !Number.isFinite(placement.offset)) return null;
  const offset = facadeOffset(facade, placement.offset, space.width);
  const anchor = shift(shift(facade.start, facade.tangent, offset * facade.length), facade.normal, .08);
  const facing = facade.normal;
  const across = [-facing[1], facing[0]];
  const point = (column, row) => shift(shift(anchor, across, (column - .5) * space.width), facing, row * space.depth);
  const corners = [point(0, 0), point(1, 0), point(1, 1), point(0, 1)];
  const zones = Array.from({ length: 6 }, (_, index) => point((index % 3 + .5) / 3, index < 3 ? .23 : .78));
  return { host: building, facade, facing, across, anchor, point, corners, zones, center: point(.5, .5) };
}

export function spaceGeometry(buildings, space, placement) {
  if (!placement || !Number.isInteger(space.floor) || space.floor < 0) return null;
  const footprint = balconyFootprint(buildings.find(({ id }) => id === placement.buildingId), space, placement);
  return footprint ? { ...footprint, height: space.floor * 3 + .28 } : null;
}

export function receivesSun(point, height, solar, buildings, geometry, space) {
  if (solar.elevation <= 0) return false;
  const ray = bearingVector(solar.azimuth);
  const rise = Math.tan(solar.elevation * radians);
  if (space.cover) {
    const atCover = shift(point, ray, 2.5 / rise);
    const fromAnchor = delta(atCover, geometry.anchor);
    const across = dot(fromAnchor, geometry.across);
    const outward = dot(fromAnchor, geometry.facing);
    if (Math.abs(across) <= space.width / 2 && outward >= 0 && outward <= space.depth) return false;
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
  const centerHeight = geometry ? geometry.height + .35 : 0;
  const points = geometry ? [geometry.center, ...geometry.zones] : [];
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
    const centerLit = geometry ? receivesSun(points[0], centerHeight, solar, site.buildings, geometry, space) : false;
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

export const plantCategories = { foliage: 'Plants & herbs', flower: 'Flowers', vegetable: 'Vegetables', fruit: 'Fruit', tree: 'Trees' };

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
  { id: 'kale', category: 'vegetable', name: 'Dwarf kale', type: 'part', min: 3.5, ideal: 5.5, cold: null, frost: -2, days: [8, 18], pot: .31, note: 'Choose a compact cultivar and plant a small start.' },
  { id: 'peas', category: 'vegetable', name: 'Dwarf snap peas', type: 'part', min: 4, ideal: 6, cold: null, frost: 0, days: [8, 18], pot: .27, note: 'Use a compact variety with a short support.' },
  { id: 'lemongrass', name: 'Lemongrass', type: 'sun', min: 5, ideal: 8, cold: null, frost: 14, days: [24, 33], habitat: 'moist', pot: .37, note: 'Choose a warm, sunny position and a roomy container.' },
  { id: 'aloe', name: 'Aloe vera', type: 'sun', min: 5, ideal: 7, cold: null, frost: 8, days: [24, 34], habitat: 'dry', pot: .30, note: 'Use a gritty mix and shelter the pot from prolonged rain.' },
  { id: 'birch', name: 'Silver birch', category: 'tree', kind: 'tree', spread: 7, height: 14, type: 'sun', min: 4, ideal: 7, cold: -29, frost: -3, days: [9, 22], habitat: 'moist', note: 'Allow for the mature canopy and check local planting guidance.' },
  { id: 'apple', name: 'Dwarf apple tree', category: 'fruit', kind: 'tree', spread: 2.6, height: 3, type: 'sun', min: 6, ideal: 8, cold: -24, frost: -2, days: [10, 23], note: 'Choose a rootstock suited to your space and a compatible pollinator where needed.' },
  { id: 'lemon', name: 'Meyer lemon tree', category: 'fruit', kind: 'tree', spread: 2.6, height: 3, type: 'sun', min: 6, ideal: 8, cold: -4, frost: 7, days: [19, 30], habitat: 'dry', note: 'Choose a sheltered, sunny spot with freely draining soil.' },
  { id: 'calendula', name: 'Calendula', category: 'flower', type: 'sun', min: 5, ideal: 7, cold: null, frost: 2, days: [12, 24], pot: .36, note: 'Give plants air circulation and deadhead for a longer display.' },
  { id: 'coneflower', name: 'Purple coneflower', category: 'flower', type: 'sun', min: 5, ideal: 7, cold: -23, frost: 4, days: [16, 29], pot: .46, note: 'Leave room for the clump to mature in well-drained soil.' },
  { id: 'strawberry', name: 'Strawberry', category: 'fruit', type: 'sun', min: 6, ideal: 9, cold: -20, frost: 1, days: [13, 24], habitat: 'moist', pot: .40, note: 'Keep the crown at soil level and leave room for runners.' },
  { id: 'raspberry', name: 'Raspberry', category: 'fruit', kind: 'shrub', spread: .85, height: 1.6, type: 'sun', min: 5.5, ideal: 8, cold: -24, frost: 1, days: [12, 24], habitat: 'moist', note: 'Provide a support and leave room to access the canes.' },
  { id: 'tomato', name: 'Cherry tomato', category: 'vegetable', type: 'sun', min: 6, ideal: 8, cold: null, frost: 10, days: [21, 31], pot: .56, note: 'Plant out after frost and provide a stake or cage.' },
  { id: 'lettuce', name: 'Red leaf lettuce', category: 'vegetable', type: 'part', min: 3, ideal: 5, max: 8, cold: null, frost: 1, days: [8, 20], habitat: 'moist', pot: .26, note: 'Choose a cooler spot during warm weather to delay bolting.' },
  { id: 'cucumber', name: 'Cucumber', category: 'vegetable', type: 'sun', min: 6, ideal: 8, cold: null, frost: 10, days: [20, 30], habitat: 'moist', spread: .65, note: 'Plant after frost and train the vine up a trellis.' },
  { id: 'pepper', name: 'Sweet bell pepper', category: 'vegetable', type: 'sun', min: 6, ideal: 8, cold: null, frost: 12, days: [22, 32], pot: .46, note: 'Transplant after frost to a warm, sheltered spot.' },
  { id: 'carrot', name: 'Carrot', category: 'vegetable', type: 'part', min: 4.5, ideal: 6.5, cold: null, frost: -1, days: [10, 23], habitat: 'moist', pot: .20, note: 'Sow directly in deep, loose soil and thin the seedlings.' },
  { id: 'potato', name: 'Potato', category: 'vegetable', type: 'sun', min: 6, ideal: 8, cold: null, frost: 0, days: [12, 24], pot: .45, note: 'Plant seed potatoes in workable soil and protect emerging shoots from frost.' },
  { id: 'zucchini', name: 'Zucchini', category: 'vegetable', type: 'sun', min: 6, ideal: 8, cold: null, frost: 9, days: [20, 30], habitat: 'moist', spread: 1.1, note: 'Allow room for the leaves and plant out after the soil warms.' },
  { id: 'sunflower', name: 'Dwarf sunflower', category: 'flower', type: 'sun', min: 6, ideal: 8, cold: null, frost: 3, days: [16, 29], pot: .38, note: 'Plant after frost in a sunny spot with freely draining soil.' },
  { id: 'rose', name: 'Compact shrub rose', category: 'flower', kind: 'shrub', spread: 1.05, height: 1.1, type: 'sun', min: 5.5, ideal: 7, cold: -18, frost: -1, days: [12, 25], note: 'Choose a locally hardy cultivar and give it fertile, well-drained soil.' },
  { id: 'hydrangea', name: 'Mophead hydrangea', category: 'flower', kind: 'shrub', spread: 1.3, height: 1.35, type: 'part', min: 2, ideal: 4, max: 6, cold: -15, frost: 1, days: [13, 25], habitat: 'moist', note: 'Choose a spot with morning sun, afternoon shade and moisture-retentive soil.' },
  { id: 'blueberry', name: 'Highbush blueberry', category: 'fruit', kind: 'shrub', spread: 1.3, height: 1.5, type: 'sun', min: 6, ideal: 8, cold: -24, frost: -1, days: [11, 25], habitat: 'moist', note: 'Use acidic, well-drained soil and select a cultivar suited to your winters.' },
];

export const plantCatalog = Object.fromEntries(catalog.map((plant) => [plant.id, { category: 'foliage', kind: 'plant', ...plant }]));
const plantAliases = {
  tomato: 'tomatoes tomat tomater solanum lycopersicum',
  cucumber: 'cucumbers gurka gurkor cucumis sativus',
  pepper: 'peppers paprika sweet capsicum capsicum annuum',
  carrot: 'carrots morot morötter daucus carota',
  potato: 'potatoes potatis solanum tuberosum',
  zucchini: 'zucchinis courgette courgettes summer squash',
  sunflower: 'sunflowers solros helianthus',
  rose: 'roses ros rosor rosa',
  blueberry: 'blueberries blåbär vaccinium',
  strawberry: 'strawberries jordgubbe jordgubbar fragaria',
  raspberry: 'raspberries hallon rubus',
  apple: 'apples äpplen äpple malus',
  peas: 'pea sugar snap sugar snaps ärtor',
  lettuce: 'salad leaf sallad',
  lavender: 'lavendel lavandula',
  basil: 'basilika ocimum',
};
function plantWords(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{Mark}/gu, '').match(/[\p{Letter}\p{Number}]+/gu) ?? [];
}
export function matchesPlant(plant, query) {
  const name = plantWords(`${plant.id} ${plant.name} ${plantAliases[plant.id] ?? ''}`);
  return plantWords(query).every((word) => name.some((part) => part.startsWith(word)));
}

export function plantingFit(plant, spot, exposureReady) {
  if (!exposureReady) return null;
  if (!spot) return 0;
  const lightPenalty = spot.penalty / Math.max(3, plant.min, plant.max ?? 0);
  const preference = Math.max(0, plant.ideal - spot.hours) * .025;
  const sunFit = clamp(1 - lightPenalty - preference, 0, 1);
  return Math.round(100 * sunFit * (plant.seasonFit ?? 1));
}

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
  const cellSize = space.garden ? Math.min(space.width, space.depth) : Math.min(space.width / 3, space.depth / 2);
  return Object.values(plantCatalog).map((plant) => {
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
    const fits = cellSize >= (plant.spread ?? plant.pot);
    const bestLight = options[0];
    const suitable = fits && !seasonal && Boolean(bestLight && bestLight.penalty <= .25);
    const climateNote = coldNight > 0 ? 'Wait for warmer nights' : hotStress > 3 ? 'Wait for cooler weather'
      : coolDay > 4 ? 'Wait for warmer days' : overwinter ? 'Plan for winter protection' : '';
    const score = (bestLight?.score ?? -100) - coldNight * .8 - coolDay * .4 - hotStress * .65 - daytimePenalty
      - habitatPenalty - (overwinter ? .35 : 0) - (fits ? 0 : 6);
    const seasonFit = nights == null && daytime == null ? null
      : clamp(1 - coldNight * .10 - coolDay * .055 - hotStress * .07 - habitatPenalty * .045, 0, 1);
    return { ...plant, options, seasonal, overwinter, fits, suitable, climateNote, score, seasonFit };
  }).sort((a, b) => Number(b.suitable) - Number(a.suitable) || b.score - a.score);
}
