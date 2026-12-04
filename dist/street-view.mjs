import { nearbyStreetNames, streetStyles } from './streets.mjs';

let colors;
function theme() {
  if (!colors) {
    const style = getComputedStyle(document.documentElement);
    colors = Object.fromEntries(['street-bg', 'street-paper', 'street-edge', 'street-primary', 'street-path', 'street-ink',
      'street-note', 'street-active', 'street-grid', 'street-building', 'street-pin', 'street-selection', 'font-body']
      .map((key) => [key, style.getPropertyValue(`--${key}`).trim()]));
  }
  return colors;
}

function path(context, points, project, close = false) {
  context.beginPath();
  for (const [index, [x, y]] of points.entries()) {
    const point = project(x, y);
    if (index) context.lineTo(...point);
    else context.moveTo(...point);
  }
  if (close) context.closePath();
}

export function drawStreetLines(context, streets, project, scale, selected = null) {
  if (!streets.length) return;
  const color = theme();
  const roads = streets.filter((item) => !item.labelsOnly).sort((a, b) => Number(a.bridge) - Number(b.bridge));
  context.save();
  context.lineJoin = 'round';
  context.lineCap = 'round';
  for (const road of roads) {
    const style = streetStyles[road.kind];
    const width = Math.max(.8, style.width * scale);
    path(context, road.points, project);
    context.lineWidth = width + .9;
    context.strokeStyle = road.kind === 'path' ? color['street-path'] : color['street-edge'];
    if (road.kind === 'path') context.setLineDash([3, 3]);
    context.stroke();
    context.setLineDash([]);
    if (road.kind === 'path') continue;
    context.lineWidth = width;
    context.strokeStyle = style.width >= 6 ? color['street-primary'] : color['street-paper'];
    context.stroke();
  }
  if (selected) {
    for (const road of streets.filter(({ name }) => name === selected)) {
      path(context, road.points, project);
      context.lineWidth = Math.max(2.6, streetStyles[road.kind].width * scale * .55);
      context.strokeStyle = color['street-active'];
      context.stroke();
    }
  }
  context.restore();
}

export function drawStreetLabels(context, streets, project, { width, height, center, small, selected }) {
  const color = theme();
  context.save();
  context.font = `650 ${small ? 10 : 11}px ${color['font-body']}`;
  context.textBaseline = 'middle';
  context.textAlign = 'center';
  context.lineJoin = 'round';
  const boxes = [];
  const names = nearbyStreetNames(streets, center).slice(0, small ? 10 : 8);
  if (selected) names.sort((a, b) => Number(b.name === selected) - Number(a.name === selected));
  for (const road of names) {
    const [x, y] = project(...road.point);
    const measured = context.measureText(road.name).width / 2 + 5;
    const box = [x - measured, y - 9, x + measured, y + 9];
    if (box[0] < 4 || box[2] > width - 4 || box[1] < (small ? 7 : 19) || box[3] > height - 6) continue;
    if (boxes.some(([minX, minY, maxX, maxY]) => box[0] < maxX && box[2] > minX && box[1] < maxY && box[3] > minY)) continue;
    boxes.push(box);
    context.lineWidth = 3;
    context.strokeStyle = color['street-paper'];
    context.strokeText(road.name, x, y);
    context.fillStyle = road.name === selected ? color['street-active'] : color['street-ink'];
    context.fillText(road.name, x, y);
  }
  context.restore();
}

export function paintStreetContext(canvas, { site, streets, selected }) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const color = theme();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const px = Math.round(width * ratio), py = Math.round(height * ratio);
  if (canvas.width !== px) canvas.width = px;
  if (canvas.height !== py) canvas.height = py;
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.fillStyle = color['street-bg'];
  context.fillRect(0, 0, width, height);
  const selectedStreet = nearbyStreetNames(streets).find(({ name }) => name === selected);
  const center = site.sample ? [25, 16] : selectedStreet ? selectedStreet.point.map((value) => value * .48) : [0, 0];
  const scale = Math.min(width, height) / (site.sample ? 107 : 265);
  const project = (x, y) => [width / 2 + (x - center[0]) * scale, height / 2 + (y - center[1]) * scale];
  const spacing = (site.sample ? 10 : 25) * scale;
  context.strokeStyle = color['street-grid'];
  context.lineWidth = .55;
  for (let x = (width / 2 - center[0] * scale) % spacing; x < width; x += spacing) {
    context.beginPath(); context.moveTo(x, 0); context.lineTo(x, height); context.stroke();
  }
  for (let y = (height / 2 - center[1] * scale) % spacing; y < height; y += spacing) {
    context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke();
  }
  for (const building of site.sample ? [] : site.buildings) {
    path(context, building.polygon, project, true);
    context.fillStyle = building.host ? color['street-selection'] : color['street-building'];
    context.fill();
  }
  if (site.sample) {
    path(context, [[0, 0], [48.64, .13], [48.1, 44.327], [.03, 44.327]], project, true);
    context.fillStyle = color['street-selection']; context.fill();
    path(context, [[20.95, 6.2], [37.2, 6.24], [37.09, 16.34], [27.42, 16.34], [27.32, 11.6], [20.95, 11.42]], project, true);
    context.fillStyle = color['street-building']; context.fill();
  }
  drawStreetLines(context, streets, project, scale, selected);
  drawStreetLabels(context, streets, project, { width, height, center, small: true, selected });
  const pin = project(...(site.sample ? [25, 20] : [0, 0]));
  context.beginPath(); context.arc(...pin, 5, 0, Math.PI * 2);
  context.fillStyle = color['street-pin']; context.strokeStyle = color['street-paper']; context.lineWidth = 2;
  context.fill(); context.stroke();
  context.fillStyle = color['street-note'];
  context.textAlign = 'left'; context.font = `650 11px ${color['font-body']}`;
  context.fillText('N', 12, 19);
  context.beginPath(); context.moveTo(16, 24); context.lineTo(16, 39); context.moveTo(12, 28); context.lineTo(16, 24); context.lineTo(20, 28);
  context.strokeStyle = color['street-note']; context.lineWidth = 1; context.stroke();
  const meters = site.sample ? 10 : 40, end = width - 13, base = height - 19;
  context.textAlign = 'center';
  context.fillText(`${meters} m`, end - meters * scale / 2, base - 4);
  context.beginPath(); context.moveTo(end - meters * scale, base - 2); context.lineTo(end - meters * scale, base + 3);
  context.lineTo(end, base + 3); context.lineTo(end, base - 2); context.stroke();
}
