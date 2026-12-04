import { bearingVector, clamp, dot, radians, receivesSun, rect, shift } from './model.mjs';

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

function projector(width, height, site, geometry, zoom, top) {
  const subject = geometry.host?.polygon.flatMap(([x,y]) => [Math.abs(x), Math.abs(y)]) ?? [8];
  const range = site.sample ? 32 : clamp(Math.max(...subject) + 22, 32, 90);
  const base = Math.min(width / (range * (width < 490 ? 1.22 : 1.58)), height / (range * 1.13));
  const scale = base * zoom * (top ? .78 : 1);
  const mapOrigin = [width * .5, height * (top ? .5 : .57)];
  const project = (x, y, z = 0) => top ? [mapOrigin[0] + x * scale, mapOrigin[1] + y * scale]
    : [mapOrigin[0] + (x - y) * scale * .78, mapOrigin[1] + ((x + y) * .405 - z * .86) * scale];
  return { project, range, scale };
}

function drawSampleGround(painter) {
  const { ground, line } = painter;
  const base = rect(-31, -30, 59, 57);
  ground(base.map(([x, y]) => [x + 1.25, y + 1.3]), 'map-shadow');
  ground(base, 'map-plot-side', 'map-edge', -1.05);
  painter.shape([[28, -30, 0], [28, 27, 0], [28, 27, -1.05], [28, -30, -1.05]], 'map-plot-side', 'map-edge');
  painter.shape([[-31, 27, 0], [28, 27, 0], [28, 27, -1.05], [-31, 27, -1.05]], 'map-plot-side', 'map-edge');
  ground(base, 'map-grass', 'map-edge');
  for (const paving of [rect(-30, -13, 57, 6), rect(8, -29, 5, 55), rect(-30, 10, 57, 5.2), rect(-13, -7, 5.5, 17)]) {
    ground(paving, 'map-road', 'map-edge');
  }
  for (const plot of [rect(-8, -6.5, 15.6, 14), rect(-24, -10.6, 11.6, 14.2), rect(13, -18, 11.4, 17.3), rect(15, 3.8, 10, 13.5), rect(-26, 15.9, 14, 9.5), rect(-6, -25, 11, 9)]) {
    ground(plot, 'map-paving', 'map-edge');
  }
  for (let x = -30; x < 27; x += 3) {
    line([[x, -10, .02], [x + 1.25, -10, .02]], 'map-line', .75);
    line([[x, 12.6, .02], [x + 1.2, 12.6, .02]], 'map-edge', 1);
  }
  for (let y = -29; y < 25; y += 3) line([[10.5, y, .02], [10.5, y + 1.2, .02]], 'map-edge', 1);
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

function drawWindows(painter, a, b, height, lit) {
  const span = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(...span);
  const levels = Math.min(20, Math.floor(height / 2.7));
  const windows = clamp(Math.floor(length / 1.8), 0, 12);
  for (let floor = 0; floor < levels; floor++) {
    const z = .85 + floor * (height / levels);
    for (let i = 0; i < windows; i++) {
      const mid = (i + .5) / windows;
      const half = Math.min(.25 / windows, .6 / length);
      const left = shift(a, span, mid - half), right = shift(a, span, mid + half);
      painter.shape([[...left, z], [...right, z], [...right, z + .96], [...left, z + .96]], lit ? 'map-window-lit' : 'map-window', 'map-line', .35);
      painter.line([[...left, z - .05], [...right, z - .05]], 'map-roof', .65);
    }
  }
}

function drawBuilding(painter, building, solar, top, detail) {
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
      if (detail) drawWindows(painter, a, b, height, lit);
    }
  }
  painter.roof([polygon, ...(building.holes ?? [])], host || solar?.elevation > 0 ? 'map-roof' : 'map-roof-green', host ? 'map-rail' : 'map-line', height);
  if (!detail) return;
  const inset = polygon.map((point) => {
    return shift(point, [center[0] - point[0], center[1] - point[1]], .12);
  });
  painter.ground(inset, 'map-roof-green', 'map-edge', height + .075);
  const [x, y] = polygon[0];
  if (!top) {
    painter.ground(rect(x + 2.2, y + 2, host ? 3.5 : 2.3, 1.2), 'map-wall-dark', 'map-edge', height + .12);
    if (host) painter.ground(rect(x + 5.8, y + 4.7, 4.5, 1.5), 'map-window-lit', 'map-line', height + .12);
  }
}

const trees = [
  [-28,-24,2.1],[-24,-23,2.4],[-20,-21,1.9],[-14,-19,1.7],[3,-22,2.1],
  [-29,1,1.5],[-27,5,1.65],[-21,6,1.25],[-15,6,1.5],[-12,8,1.1],
  [-7,18,1.6],[-4,20,2.2],[-1,22,1.8],[5,18,2.15],[6,22,1.8],
  [24,22,2],[20,23,1.75],[-26,22,1.4],[24,-22,1.7],[24,-7,1.8],[26,1,1.25],
  [4,8,1], [6.8,8.5,1.05], [-9,7.8,1.05], [-26,-15,.9], [-4,-17,1.3],
];
function drawTree(context, project, x, y, radius, scale, top) {
  const c = colors();
  const ellipse = (cx, cy, rx, ry, fill) => {
    context.beginPath();
    context.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
    context.fillStyle = c[fill];
    context.fill();
  };
  const base = project(x, y);
  const r = radius * scale * .69;
  ellipse(base[0] + r * .34, base[1] + 1, r, r * .42, 'map-shadow');
  const [cx, cy] = project(x, y, top ? 0 : radius * 1.52);
  context.strokeStyle = c['map-wood'];
  context.lineWidth = Math.max(1, r * .13);
  context.beginPath();
  context.moveTo(...base);
  context.lineTo(cx, cy);
  context.stroke();
  ellipse(cx + r * .16, cy + r * .15, r, r * .8, 'map-plant-dark');
  ellipse(cx - r * .28, cy - r * .16, r * .71, r * .69, 'map-plant');
  ellipse(cx + r * .28, cy - r * .26, r * .67, r * .72, 'map-plant');
  ellipse(cx - r * .23, cy - r * .46, r * .53, r * .49, 'map-plant-light');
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
  const label = 'My space';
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

export function paintScene(canvas, { site, geometry, space, solar, zoom, top, placements }) {
  const surface = prepare(canvas);
  if (!surface) return null;
  const { context, width, height } = surface;
  const { project, range, scale } = projector(width, height, site, geometry, zoom, top);
  const painter = shapePainter(context, project);
  const c = colors();
  context.fillStyle = c.model;
  context.fillRect(0, 0, width, height);
  drawGrid(painter, range);
  if (site.sample) drawSampleGround(painter);
  drawShadows(context, painter, site.buildings, solar, range);
  const objects = site.buildings.map((building) => ({
    depth: building.polygon.reduce((sum, [x, y]) => sum + x + y, 0) / building.polygon.length,
    draw: () => drawBuilding(painter, building, solar, top, site.sample),
  }));
  if (site.sample) {
    for (const [x, y, radius] of trees) objects.push({ depth: x + y, draw: () => drawTree(context, project, x, y, radius, scale, top) });
  }
  objects.sort((a, b) => a.depth - b.depth).forEach(({ draw }) => draw());
  drawSpace(painter, geometry, space, site, solar, top);
  if (!solar || solar.elevation <= 0) {
    context.fillStyle = c['map-night'];
    context.fillRect(0, 0, width, height);
  }
  const plantPoints = placements.map((plant, index) => plant ? project(...geometry.zones[index], geometry.height + .8) : null);
  if (!plantPoints.some(Boolean)) drawPin(context, project, geometry, width, height, top);
  return { plantPoints, width, height, pixelsPerMeter: scale * (top ? 1 : .88) };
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
