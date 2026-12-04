import { bearingVector, clamp, dot, radians, receivesSun, shift } from './model.mjs?v=boundary';

const colorNames = [
  'model', 'grid', 'green', 'panel', 'muted', 'gold', 'gold-ink', 'gold-bright', 'mint-line',
  'map-grass', 'map-paving', 'map-road', 'map-edge', 'map-plot', 'map-plot-side', 'map-wall',
  'map-wall-dark', 'map-roof', 'map-roof-green', 'map-line', 'map-window', 'map-window-lit',
  'map-shadow', 'map-plant', 'map-plant-light', 'map-plant-dark', 'map-wood', 'map-sun', 'map-rail', 'map-night',
];
let palette;
function colors() {
  if (!palette) {
    const style = getComputedStyle(document.documentElement);
    palette = Object.fromEntries(colorNames.map((name) => [name, style.getPropertyValue(`--${name}`).trim()]));
  }
  return palette;
}

function prepare(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return null;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const pixelsX = Math.round(width * ratio), pixelsY = Math.round(height * ratio);
  if (canvas.width !== pixelsX) canvas.width = pixelsX;
  if (canvas.height !== pixelsY) canvas.height = pixelsY;
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  return { context, width, height };
}

function shapePainter(context, project) {
  const c = colors();
  function path(points) {
    points.forEach(([x, y, z], i) => {
      const p = project(x, y, z);
      if (i === 0) context.moveTo(...p);
      else context.lineTo(...p);
    });
  }
  function shape(points, fill, stroke, weight = .7) {
    context.beginPath();
    path(points);
    context.closePath();
    if (fill) { context.fillStyle = c[fill]; context.fill(); }
    if (stroke) { context.strokeStyle = c[stroke]; context.lineWidth = weight; context.stroke(); }
  }
  function line(points, stroke, weight = .75) {
    context.beginPath();
    path(points);
    context.strokeStyle = c[stroke];
    context.lineWidth = weight;
    context.stroke();
  }
  const ground = (points, fill, stroke, z = 0) => shape(points.map(([x, y]) => [x, y, z]), fill, stroke);
  function roof(rings, color, outline, height) {
    context.beginPath();
    for (const ring of rings) {
      path(ring.map(([x, y]) => [x, y, height]));
      context.closePath();
    }
    context.fillStyle = c[color];
    context.fill('evenodd');
    context.lineWidth = .7;
    context.strokeStyle = c[outline];
    context.stroke();
  }
  return { path, shape, line, ground, roof };
}

function projector(width, height, geometry, zoom, top) {
  const polygon = geometry.host.polygon;
  const center = polygon.reduce(([x, y], point) => [x + point[0] / polygon.length, y + point[1] / polygon.length], [0, 0]);
  const subject = polygon.flatMap(([x, y]) => [Math.abs(x - center[0]), Math.abs(y - center[1])]);
  const range = clamp(Math.max(...subject) + 22, 32, 90);
  const base = Math.min(width / (range * (width < 490 ? 1.22 : 1.58)), height / (range * 1.13));
  const scale = base * zoom * (top ? .78 : 1);
  const mapOrigin = [width * .5, height * (top ? .5 : .57)];
  const project = (x, y, z = 0) => {
    const dx = x - center[0], dy = y - center[1];
    return top ? [mapOrigin[0] + dx * scale, mapOrigin[1] + dy * scale]
      : [mapOrigin[0] + (dx - dy) * scale * .78, mapOrigin[1] + ((dx + dy) * .405 - z * .86) * scale];
  };
  return { project, range, scale };
}

function drawGrid(painter, range) {
  const extent = Math.max(175, range * 2.4);
  const spacing = range > 62 ? 8 : 5;
  for (let x = -extent; x <= extent; x += spacing) painter.line([[x, -extent], [x, extent]], 'grid', .55);
  for (let y = -extent; y <= extent; y += spacing) painter.line([[-extent, y], [extent, y]], 'grid', .55);
}

function drawShadows(context, painter, buildings, solar, range) {
  if (!solar || solar.elevation <= 0) return;
  const ray = bearingVector(solar.azimuth + 180);
  const slope = Math.tan(solar.elevation * radians);
  const c = colors();
  context.beginPath();
  for (const building of buildings) {
    const { polygon, height } = building;
    const length = Math.min(height / slope, range * 6);
    const roofShadow = polygon.map((point) => shift(point, ray, length));
    // Use consistent winding so overlapping volumes read as one shadow.
    const append = (points) => {
      const sum = points.reduce((total, point, i) => {
        const next = points[(i + 1) % points.length];
        return total + point[0] * next[1] - next[0] * point[1];
      }, 0);
      painter.path(sum < 0 ? points.slice().reverse() : points);
      context.closePath();
    };
    append(roofShadow);
    for (let i = 0; i < polygon.length; i++) {
      const next = (i + 1) % polygon.length;
      append([polygon[i], polygon[next], roofShadow[next], roofShadow[i]]);
    }
  }
  context.fillStyle = c['map-shadow'];
  context.fill();
}

function drawBuilding(painter, building, solar, top) {
  const { polygon, height, host, minHeight = 0 } = building;
  const center = polygon.reduce(([x, y], p) => [x + p[0] / polygon.length, y + p[1] / polygon.length], [0, 0]);
  const sun = bearingVector(solar?.azimuth ?? 225);
  if (!top) {
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      let normal = [b[1] - a[1], a[0] - b[0]];
      if (dot(normal, [center[0] - a[0], center[1] - a[1]]) > 0) normal = [-normal[0], -normal[1]];
      if (normal[0] + normal[1] < 0) continue;
      const lit = solar?.elevation > 0 && dot(normal, sun) > 0;
      painter.shape([[...a, minHeight], [...b, minHeight], [...b, height], [...a, height]], lit ? 'map-wall' : 'map-wall-dark', 'map-line', .65);
    }
  }
  painter.roof([polygon, ...(building.holes ?? [])], host || solar?.elevation > 0 ? 'map-roof' : 'map-roof-green', host ? 'map-rail' : 'map-line', height);
}

function drawSpace(painter, geometry, space, site, solar, top) {
  const { corners, height, point } = geometry;
  const lit = (point) => solar && receivesSun(point, height + .35, solar, site.buildings, geometry, space);
  painter.ground(corners, 'map-plant-dark', 'map-rail', height - .17);
  painter.ground(corners, 'map-plant-light', 'map-rail', height);
  for (let i = 0; i < 6; i++) {
    const column = i % 3 / 3, row = i < 3 ? 0 : .5;
    painter.ground([point(column, row), point(column + 1 / 3, row), point(column + 1 / 3, row + .5), point(column, row + .5)],
      lit(geometry.zones[i]) ? 'map-sun' : 'map-plant-light', 'map-line', height + .015);
  }
  if (top) return;
  const railHeight = height + .83;
  for (const i of [1, 2, 3]) {
    const j = (i + 1) % 4;
    painter.line([[...corners[i], railHeight], [...corners[j], railHeight]], 'map-rail', 1.65);
    for (const fraction of [0, .33, .66, 1]) {
      const a = corners[i], b = corners[j];
      const p = shift(a, [b[0] - a[0], b[1] - a[1]], fraction);
      painter.line([[...p, height], [...p, railHeight]], 'map-rail', 1.03);
    }
  }
}

function drawPin(context, project, geometry, width, height, top) {
  const c = colors();
  const [px, py] = project(...geometry.point(.55, .93), geometry.height + .3);
  const label = 'Balcony';
  const x = clamp(px - (top ? 28 : 57), 6, width - 63);
  const y = clamp(py + 23, 58, height - 44);
  if (px < 3 || py < 5 || px > width - 3 || py > height - 5) return;
  context.beginPath();
  context.moveTo(px, py);
  context.lineTo(x + 27, y);
  context.strokeStyle = c['map-rail'];
  context.lineWidth = 1.2;
  context.stroke();
  context.beginPath();
  context.arc(px, py, 3.2, 0, Math.PI * 2);
  context.fillStyle = c['green'];
  context.fill();
  context.beginPath();
  context.roundRect(x, y, 61, 22, 5);
  context.fillStyle = c['green'];
  context.fill();
  context.fillStyle = c['panel'];
  context.textAlign = 'center';
  context.font = `600 10px ${getComputedStyle(document.documentElement).getPropertyValue('--font-body')}`;
  context.fillText(label, x + 30.5, y + 14.3);
}

export function paintScene(canvas, { site, geometry, space, solar, zoom, top }) {
  const surface = prepare(canvas);
  if (!surface) return null;
  const { context, width, height } = surface;
  const { project, range, scale } = projector(width, height, geometry, zoom, top);
  const painter = shapePainter(context, project);
  const c = colors();
  context.fillStyle = c.model;
  context.fillRect(0, 0, width, height);
  drawGrid(painter, range);
  drawShadows(context, painter, site.buildings, solar, range);
  const objects = site.buildings.map((building) => ({
    depth: building.polygon.reduce((sum, [x, y]) => sum + x + y, 0) / building.polygon.length,
    draw: () => drawBuilding(painter, building, solar, top),
  }));
  objects.sort((a, b) => a.depth - b.depth).forEach(({ draw }) => draw());
  drawSpace(painter, geometry, space, site, solar, top);
  if (!solar || solar.elevation <= 0) {
    context.fillStyle = c['map-night'];
    context.fillRect(0, 0, width, height);
  }
  drawPin(context, project, geometry, width, height, top);
  return { pixelsPerMeter: scale * (top ? 1 : .88) };
}

export function paintSunChart(canvas, path, minute, solar) {
  const surface = prepare(canvas);
  if (!surface) return;
  const { context, width, height } = surface;
  const c = colors();
  const floor = height - 16;
  const max = Math.max(30, ...path.map(({ elevation }) => elevation));
  const x = (minute) => 4 + minute / 1440 * (width - 8);
  const y = (elevation) => floor - Math.max(0, elevation) / max * (floor - 9);
  context.beginPath();
  context.moveTo(x(0), floor);
  context.lineTo(x(1440), floor);
  context.setLineDash([3, 3]);
  context.lineWidth = 1;
  context.strokeStyle = c['gold-ink'];
  context.stroke();
  context.setLineDash([]);
  context.beginPath();
  context.moveTo(x(0), floor);
  for (const point of path) context.lineTo(x(point.minute), y(point.elevation));
  context.lineTo(x(1440), floor);
  context.fillStyle = c['gold-bright'];
  context.globalAlpha = .35;
  context.fill();
  context.globalAlpha = 1;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (a.elevation < 0 && b.elevation < 0 || a.minute === b.minute) continue;
    context.beginPath();
    context.moveTo(x(a.minute), y(a.elevation));
    context.lineTo(x(b.minute), y(b.elevation));
    context.lineWidth = b.lit ? 2.1 : 1.35;
    context.strokeStyle = b.lit ? c['gold-ink'] : c.gold;
    context.stroke();
  }
  if (solar) {
    context.beginPath();
    context.arc(x(minute), y(solar.elevation), 4, 0, 2 * Math.PI);
    context.fillStyle = c['gold-ink'];
    context.fill();
    context.strokeStyle = c.panel;
    context.lineWidth = 1.2;
    context.stroke();
  }
  context.fillStyle = c['gold-ink'];
  context.font = `500 9px ${getComputedStyle(document.documentElement).getPropertyValue('--font-body')}`;
  context.textAlign = 'left';
  context.fillText('00', 4, height - 3);
  context.textAlign = 'center';
  context.fillText('12', width / 2, height - 3);
  context.textAlign = 'right';
  context.fillText('24', width - 4, height - 3);
}
