import { nearbyStreetNames, streetStyles } from './streets.mjs?v=geocoder-resilient';

let colors;
function theme() {
  if (!colors) {
    const style = getComputedStyle(document.documentElement);
    colors = Object.fromEntries(['street-paper', 'street-edge', 'street-primary', 'street-path', 'street-ink', 'font-body']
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

export function drawStreetLines(context, streets, project, scale) {
  if (!streets.length) return;
  const color = theme();
  const surfaces = streets.filter((item) => !item.labelsOnly);
  const roads = (surfaces.length ? surfaces : [...streets]).sort((a, b) => Number(a.bridge) - Number(b.bridge));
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
  context.restore();
}

export function drawStreetLabels(context, streets, project, { width, height, center, small }) {
  const color = theme();
  context.save();
  context.font = `650 ${small ? 10 : 11}px ${color['font-body']}`;
  context.textBaseline = 'middle';
  context.textAlign = 'center';
  context.lineJoin = 'round';
  const boxes = [];
  const names = nearbyStreetNames(streets, center).slice(0, small ? 10 : 8);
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
    context.fillStyle = color['street-ink'];
    context.fillText(road.name, x, y);
  }
  context.restore();
}
