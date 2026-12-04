import { balconyFootprint, buildingFacades, directions, nearestFacade, pointInPolygon } from './model.mjs?v=seasons';
import { boundsOf } from './plot-model.mjs?v=seasons';
import { drawStreetLines } from './street-view.mjs?v=facade';
import { siteStreets } from './streets.mjs?v=facade';

const $ = (id) => document.getElementById(id);
const meters = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
export const facadeDirection = (facade) => directions[Math.round(facade.bearing / 45) % directions.length];

function path(context, points, project, close = true) {
  for (const [index, point] of points.entries()) {
    if (index) context.lineTo(...project(point));
    else context.moveTo(...project(point));
  }
  if (close) context.closePath();
}

export function mountBalcony({ chooseBuilding, place, resize }) {
  const canvas = $('facade-map');
  const source = $('facade-token');
  const buildingInput = $('facade-building');
  const sideInput = $('facade-side');
  const offsetInput = $('facade-offset');
  let study, building, facades = [], view, held, preview, pending;
  let colors;

  function draw() {
    pending = null;
    if (!building || !study) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    if (!colors) {
      const style = getComputedStyle(document.documentElement);
      colors = Object.fromEntries(['plot-paper', 'plot-grid', 'plot-house', 'plot-house-edge', 'plot-muted', 'plot-select', 'plot-boundary', 'plot-text-halo', 'gold-wash']
        .map((key) => [key, style.getPropertyValue(`--${key}`).trim()]));
    }
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(width * ratio), py = Math.round(height * ratio);
    if (canvas.width !== px) canvas.width = px;
    if (canvas.height !== py) canvas.height = py;
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const { minX, maxX, minY, maxY } = boundsOf(building.polygon);
    const margin = Math.max(6, study.space.depth + 1);
    const scale = Math.min(width / (maxX - minX + margin * 2), height / (maxY - minY + margin * 2));
    const center = [(minX + maxX) / 2, (minY + maxY) / 2];
    const project = ([x, y]) => [width / 2 + (x - center[0]) * scale, height / 2 + (y - center[1]) * scale];
    view = { scale, unproject(x, y) { return [center[0] + (x - width / 2) / scale, center[1] + (y - height / 2) / scale]; } };
    context.fillStyle = colors['plot-paper'];
    context.fillRect(0, 0, width, height);
    const spacing = (scale < 3 ? 5 : 2) * scale;
    context.lineWidth = .65;
    context.strokeStyle = colors['plot-grid'];
    const [zeroX, zeroY] = project([0, 0]);
    for (let x = zeroX % spacing; x < width; x += spacing) {
      context.beginPath(); context.moveTo(x, 0); context.lineTo(x, height); context.stroke();
    }
    for (let y = zeroY % spacing; y < height; y += spacing) {
      context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke();
    }
    drawStreetLines(context, siteStreets(study.site), (x, y) => project([x, y]), scale);
    context.save();
    context.globalAlpha = .45;
    context.fillStyle = colors['plot-house'];
    context.strokeStyle = colors['plot-house-edge'];
    context.lineWidth = 1;
    for (const neighbor of study.buildings) {
      if (neighbor.id === building.id) continue;
      context.beginPath();
      path(context, neighbor.polygon, project);
      for (const ring of neighbor.holes ?? []) path(context, ring, project);
      context.fill('evenodd');
      context.stroke();
    }
    context.restore();
    context.beginPath();
    path(context, building.polygon, project);
    for (const ring of building.holes ?? []) path(context, ring, project);
    context.fillStyle = colors['plot-house']; context.fill('evenodd');
    context.strokeStyle = colors['plot-house-edge']; context.lineWidth = 2; context.stroke();
    for (const facade of facades) {
      if (facade.length < study.space.width) continue;
      context.beginPath(); path(context, [facade.start, facade.end], project, false);
      context.strokeStyle = colors[facade.id === preview?.facadeId ? 'plot-select' : 'plot-boundary'];
      context.lineWidth = facade.id === preview?.facadeId ? 5 : held ? 3 : 1.5;
      context.stroke();
    }
    for (const other of study.balconies) {
      if (other.id === study.id || other.buildingId !== building.id) continue;
      const marker = balconyFootprint(building, other.space, other.placement);
      if (!marker) continue;
      context.beginPath(); path(context, marker.corners, project);
      context.fillStyle = colors['plot-text-halo']; context.fill();
      context.strokeStyle = colors['plot-muted']; context.lineWidth = 1.8; context.stroke();
    }
    const footprint = balconyFootprint(building, study.space, preview ?? study.placement);
    if (footprint) {
      context.beginPath(); path(context, footprint.corners, project);
      context.fillStyle = colors['gold-wash']; context.fill();
      context.strokeStyle = colors['plot-select']; context.lineWidth = 2.5; context.stroke();
      const [x, y] = project(footprint.center);
      context.beginPath(); context.arc(x, y, 3.2, 0, Math.PI * 2);
      context.fillStyle = colors['plot-select']; context.fill();
    }
    context.font = '650 12px system-ui';
    context.fillStyle = colors['plot-boundary'];
    context.fillText('N', 12, 19);
    context.beginPath(); context.moveTo(16, 24); context.lineTo(16, 39); context.moveTo(12, 28); context.lineTo(16, 24); context.lineTo(20, 28);
    context.strokeStyle = colors['plot-boundary']; context.lineWidth = 1.1; context.stroke();
    const metersAcross = scale > 12 ? 2 : scale > 4 ? 5 : 10;
    const left = width - 18 - metersAcross * scale, right = width - 18;
    context.beginPath(); context.moveTo(left, height - 19); context.lineTo(left, height - 14); context.lineTo(right, height - 14); context.lineTo(right, height - 19); context.stroke();
    context.fillText(`${metersAcross} m`, left, height - 23);
  }

  function queue() {
    if (pending == null) pending = requestAnimationFrame(draw);
  }
  function candidate(event) {
    if (!view || !building) return null;
    const box = canvas.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    if (x < 0 || y < 0 || x > box.width || y > box.height) return null;
    const point = view.unproject(x, y);
    const nearest = nearestFacade(facades, point, study.space.width, Math.max(26 / view.scale, 1.1));
    return nearest ? { ...nearest, buildingId: building.id } : null;
  }
  function stop(event) {
    if (held?.id !== event.pointerId) return;
    const target = held.node;
    const match = event.type === 'pointerup' ? candidate(event) : null;
    held = null;
    preview = null;
    canvas.classList.remove('dragging');
    if (match) place(match);
    else if (event.type === 'pointerup' && target === source) $('facade-status').textContent = 'Drop the balcony near an outlined wall.';
    queue();
  }
  for (const node of [source, canvas]) {
    node.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || held || !building) return;
      if (node === canvas && !candidate(event)) {
        const box = canvas.getBoundingClientRect();
        const point = view?.unproject(event.clientX - box.left, event.clientY - box.top);
        const footprint = balconyFootprint(building, study.space, study.placement);
        if (!point || !footprint || !pointInPolygon(point, footprint.corners)) return;
      }
      held = { id: event.pointerId, node };
      node.setPointerCapture(event.pointerId);
      canvas.classList.add('dragging');
      preview = candidate(event);
      queue();
    });
    node.addEventListener('pointermove', (event) => {
      if (held?.id !== event.pointerId) return;
      preview = candidate(event);
      queue();
    });
    node.addEventListener('pointerup', stop);
    node.addEventListener('pointercancel', stop);
  }
  source.addEventListener('click', (event) => {
    if (event.detail !== 0) return;
    sideInput.closest('details').open = true;
    sideInput.focus();
  });
  function chooseSide() {
    if (!sideInput.value || !building) return;
    place({ facadeId: sideInput.value, offset: Number(offsetInput.value) / 100, buildingId: building.id });
  }
  sideInput.addEventListener('change', chooseSide);
  offsetInput.addEventListener('input', chooseSide);
  buildingInput.addEventListener('change', () => chooseBuilding(buildingInput.value));
  $('facade-remove').addEventListener('click', () => place(null));
  const fields = { floor: 'floor', width: 'space-width', depth: 'space-depth', cover: 'cover' };
  for (const [key, id] of Object.entries(fields)) {
    $(id).addEventListener('change', (event) => {
      const input = event.target;
      const value = input.value;
      if (!input.validity.valid || key !== 'floor' && key !== 'cover' && !value) {
        input.value = study.space[key];
        return;
      }
      resize(key, key === 'cover' ? value === '1' : value === '' ? null : Number(value));
    });
  }
  new ResizeObserver(queue).observe(canvas);
  return {
    update(next) {
      if (held && study?.id !== next.selected.id) {
        held = null;
        preview = null;
        canvas.classList.remove('dragging');
      }
      study = { ...next, ...next.selected };
      building = study.buildings.find(({ id }) => id === study.buildingId);
      facades = buildingFacades(building);
      $('facade-editor').hidden = !building;
      $('balcony-unmapped').hidden = Boolean(building);
      if (!building) { view = null; return; }
      buildingInput.replaceChildren(...next.buildings.map(({ id, label }) => new Option(label, id)));
      buildingInput.value = building.id;
      sideInput.replaceChildren(new Option('Choose a side', ''), ...facades.filter(({ length }) => length >= study.space.width).map((facade) =>
        new Option(`${facadeDirection(facade)}${facade.courtyard ? ' courtyard' : ''} wall (${meters.format(facade.length)} m)`, facade.id)));
      const footprint = balconyFootprint(building, study.space, study.placement);
      sideInput.value = footprint?.facade.id ?? '';
      offsetInput.disabled = !footprint;
      offsetInput.value = footprint ? Math.round(study.placement.offset * 100) : 50;
      for (const [key, id] of Object.entries(fields)) $(id).value = key === 'cover' ? Number(study.space[key]) : study.space[key] ?? '';
      $('facade-remove').hidden = !footprint;
      $('facade-status').textContent = footprint ? `${facadeDirection(footprint.facade)}-facing balcony placed.${study.space.floor == null ? ' Enter the floor to calculate sunlight.' : ''}`
        : facades.some(({ length }) => length >= study.space.width) ? 'No balcony placed. Drag it to a wall or choose a side.'
        : 'No wall is wide enough for this balcony width. Check the dimensions.';
      canvas.setAttribute('aria-label', `${building.label}, north-up footprint for ${study.name}. ${$('facade-status').textContent}`);
      queue();
    },
  };
}
