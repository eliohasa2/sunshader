import { balconyFootprint, bearingVector, buildingFacades, clamp, plantCatalog } from './model.mjs?v=seasons';
import { plantCutout } from './plant-visual.mjs?v=seasons';
import { drawStreetLabels, drawStreetLines } from './street-view.mjs?v=geocoder-resilient';
import { areaOf, centerOf, exposureBand, featureTypes, geometryOf, litAt, rayFor } from './plot-model.mjs?v=geocoder-resilient';

const colorKeys = ['plot-paper', 'plot-grid', 'plot-grid-major', 'plot-lawn', 'plot-lawn-3d', 'plot-earth',
  'plot-boundary', 'plot-boundary-halo', 'plot-shadow-hatch', 'plot-shadow', 'plot-night', 'plot-ink', 'plot-text-halo', 'plot-muted', 'plot-select',
  'plot-balcony-edge', 'plot-balcony-sun', 'plot-balcony-shade', 'plot-balcony-face', 'plot-balcony-cover',
  'plot-house', 'plot-house-edge', 'plot-garage', 'plot-garage-edge', 'plot-glass', 'plot-glass-edge',
  'plot-hedge', 'plot-hedge-edge', 'plot-tree', 'plot-tree-edge', 'plot-shrub', 'plot-shrub-edge',
  'plot-bed', 'plot-bed-edge', 'plot-garden', 'plot-garden-edge', 'plot-patio', 'plot-patio-edge',
  'plot-path', 'plot-path-edge', 'plot-plant', 'plot-plant-edge', 'plot-wall-lit', 'plot-wall-shade',
  'plot-fence', 'plot-fence-edge', 'plot-vehicle', 'plot-vehicle-edge', 'plot-vehicle-roof',
  'plot-house-model', 'plot-garage-model', 'plot-greenhouse-model', 'plot-hedge-model',
  'plot-bed-model', 'plot-garden-model', 'plot-grass-facet', 'plot-tree-facet',
  'plot-sun-0', 'plot-sun-1', 'plot-sun-2', 'plot-sun-3', 'plot-sun-4', 'plot-sun-5', 'plot-sun-6'];
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
let palette;
const plantArtwork = new Map();
const plantIDs = Object.fromEntries(Object.values(plantCatalog).map(({ id, name }) => [name, id]));

function plantMarker(view, { x, y, height, width, depth, kind, plantId }) {
  const z = view.top ? 0 : kind === 'tree' ? height * .57 : kind === 'shrub' ? height * .5 : .25;
  const point = view.project(x, y, z);
  const size = Math.max(22, view.scale * Math.max(width, depth) * (plantId && kind === 'plant' ? 1.8 : 1.07));
  return { point, size };
}

export function plantAtScreen(view, features, [x, y]) {
  let nearest, nearestDistance = Infinity;
  for (const item of features) {
    if (!featureTypes[item.kind].crown) continue;
    const { point: [px, py], size } = plantMarker(view, item);
    const distance = Math.hypot(x - px, y - py);
    if (distance <= size / 2 + 5 && distance < nearestDistance) {
      nearest = item;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function plantSymbol(ctx, view, feature, redraw) {
  const id = feature.plantId ?? plantIDs[feature.label];
  if (!id) return false;
  if (!plantArtwork.has(id)) {
    const artwork = new Image();
    artwork.addEventListener('load', redraw, { once: true });
    artwork.src = plantCutout(id);
    plantArtwork.set(id, artwork);
  }
  const artwork = plantArtwork.get(id);
  if (!artwork.complete || !artwork.naturalWidth) return false;
  const { point: [x, y], size } = plantMarker(view, feature);
  ctx.drawImage(artwork, x - size / 2, y - size / 2, size, size);
  return true;
}

function canvasSurface(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const deviceWidth = Math.round(dpr * width), deviceHeight = Math.round(dpr * height);
  if (canvas.width !== deviceWidth) canvas.width = deviceWidth;
  if (canvas.height !== deviceHeight) canvas.height = deviceHeight;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width, height };
}

function camera(plot, options, width, height) {
  const { mode, zoom, pan, angle } = options;
  const top = mode !== '3d';
  const [cx, cy] = centerOf(plot.boundary);
  const c = top ? 1 : Math.cos(angle), s = top ? 0 : Math.sin(angle);
  const pitch = top ? 1 : .65;
  const drop = top ? 0 : .76;
  const rotated = plot.boundary.map(([x, y]) => [(x - cx) * c - (y - cy) * s, ((x - cx) * s + (y - cy) * c) * pitch]);
  const xSpan = Math.max(...rotated.map(([x]) => x)) - Math.min(...rotated.map(([x]) => x));
  const ySpan = Math.max(...rotated.map(([, y]) => y)) - Math.min(...rotated.map(([, y]) => y));
  const padding = Math.min(102, width * .19);
  const heightAllowance = top ? 0 : Math.min(height * .16, 86);
  const scale = Math.min((width - padding) / xSpan, (height - padding - heightAllowance) / ySpan) * zoom;
  const centerX = width / 2 + pan[0], centerY = height / 2 + pan[1] + (top ? 0 : heightAllowance * .2);
  const project = (x, y, z = 0) => [centerX + ((x - cx) * c - (y - cy) * s) * scale,
    centerY + (((x - cx) * s + (y - cy) * c) * pitch - z * drop) * scale];
  const unproject = (x, y, z = 0) => {
    const px = (x - centerX) / scale, py = ((y - centerY) / scale + z * drop) / pitch;
    return [cx + px * c + py * s, cy - px * s + py * c];
  };
  return { project, unproject, scale, c, s, top, pitch };
}

function painter(ctx, project) {
  const color = (key) => palette[`plot-${key}`];
  function path(points, close = true) {
    points.forEach(([x, y, z], i) => {
      const p = project(x, y, z);
      if (i) ctx.lineTo(...p);
      else ctx.moveTo(...p);
    });
    if (close) ctx.closePath();
  }
  function polygon(points, { fill, stroke, weight = 1, dash = [], holes = [] } = {}) {
    ctx.beginPath();
    path(points);
    holes.forEach((hole) => path(hole));
    if (fill) { ctx.fillStyle = color(fill); ctx.fill('evenodd'); }
    if (stroke) { ctx.lineWidth = weight; ctx.strokeStyle = color(stroke); ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]); }
  }
  return { path, polygon, color };
}

function drawGrid(ctx, width, height, view) {
  const { scale, project } = view;
  const [left, top] = project(0, 0);
  const step = scale < 6 ? Math.ceil(8 / scale) : 1;
  for (const [extent, start, horizontal] of [[width, left, true], [height, top, false]]) {
    const pixels = scale * step;
    for (let n = Math.floor(-start / pixels); start + n * pixels < extent; n++) {
      const pos = start + n * pixels;
      ctx.beginPath();
      ctx.moveTo(horizontal ? pos : 0, horizontal ? 0 : pos);
      ctx.lineTo(horizontal ? pos : width, horizontal ? height : pos);
      ctx.lineWidth = horizontal ? .65 : .7;
      ctx.strokeStyle = n % 5 === 0 ? palette['plot-grid-major'] : palette['plot-grid'];
      ctx.stroke();
    }
  }
}

function drawExposure(ctx, paint, view, plot, exposure) {
  if (!exposure) return;
  ctx.save();
  ctx.beginPath();
  paint.path(plot.boundary);
  ctx.clip();
  const pixels = exposure.step * view.scale;
  for (const { x, y, minutes } of exposure.cells) {
    const [left, top] = view.project(x - exposure.step / 2, y - exposure.step / 2);
    ctx.fillStyle = paint.color(`sun-${exposureBand(minutes)}`);
    const right = Math.round(left + pixels), bottom = Math.round(top + pixels);
    ctx.fillRect(Math.round(left), Math.round(top), right - Math.round(left), bottom - Math.round(top));
  }
  ctx.restore();
}

function traceShade(paint, plot, ray) {
  if (!ray) {
    paint.path(plot.boundary);
    return;
  }
  const { minX, minY, maxX, maxY } = plot.bounds;
  const spacing = Math.max(.22, Math.ceil(Math.max((maxX - minX) / 132, (maxY - minY) / 132) * 6) / 6);
  for (let y = minY; y < maxY; y += spacing) {
    let run = null;
    for (let x = minX; x <= maxX + spacing; x += spacing) {
      const shade = x <= maxX && !litAt(plot, x + spacing / 2, y + spacing / 2, ray, .03);
      if (shade && run == null) run = x;
      if (shade || run == null) continue;
      paint.path([[run, y], [x, y], [x, y + spacing * 1.02], [run, y + spacing * 1.02]]);
      run = null;
    }
  }
}

function drawShadows(ctx, paint, plot, solar, hatch) {
  if (!solar) return;
  const ray = rayFor(solar);
  ctx.save();
  ctx.beginPath();
  paint.path(plot.boundary);
  ctx.clip();
  ctx.beginPath();
  traceShade(paint, plot, ray);
  if (hatch) {
    ctx.clip();
    ctx.beginPath();
    for (let x = -hatch.height; x < hatch.width; x += 8) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x + hatch.height, hatch.height);
    }
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = paint.color('shadow-hatch');
    ctx.stroke();
  } else {
    ctx.fillStyle = paint.color(ray ? 'shadow' : 'night');
    ctx.fill();
  }
  ctx.restore();
}

function solid(ctx, paint, view, feature, solar, selected) {
  const { points, holes, height, kind, minHeight = 0 } = feature;
  const [cx, cy] = centerOf(points);
  const sun = bearingVector(solar?.azimuth ?? 225);
  const raised = (ring, z) => ring.map(([x, y]) => [x, y, z]);
  const baseColor = kind === 'greenhouse' ? 'glass' : kind;
  const modeled = ['house', 'garage', 'greenhouse', 'hedge'].includes(kind) ? `${kind}-model` : baseColor;
  const vehicle = kind === 'vehicle';
  const roofHeight = vehicle ? height * .64 : height;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    let nx = b[1] - a[1], ny = a[0] - b[0];
    if (nx * (cx - a[0]) + ny * (cy - a[1]) > 0) { nx = -nx; ny = -ny; }
    if (nx * view.s + ny * view.c < 0) continue;
    const face = [[...a, minHeight], [...b, minHeight], [...b, roofHeight], [...a, roofHeight]];
    paint.polygon(face, { fill: modeled, stroke: `${baseColor}-edge`, weight: .7 });
    if (kind !== 'greenhouse') paint.polygon(face, { fill: sun[0] * nx + sun[1] * ny > 0 ? 'wall-lit' : 'wall-shade' });
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!['house', 'garage'].includes(kind) || length < 2.5 || view.scale < 5) continue;
    const count = Math.min(11, Math.floor(length / 2.5)), levels = Math.min(4, Math.floor(height / 2.7));
    for (let i = 0; i < count; i++) {
      const middle = (i + .5) / count;
      const q = Math.min(.25 / count, .63 / length);
      const at = (u, z) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, z];
      for (let level = 0; level < levels; level++) {
        const bottom = .9 + level * (height / levels);
        paint.polygon([at(middle - q, bottom), at(middle + q, bottom), at(middle + q, bottom + .9), at(middle - q, bottom + .9)], { fill: `${baseColor}-edge` });
      }
    }
  }
  paint.polygon(raised(points, roofHeight), { fill: modeled, stroke: selected ? 'select' : `${baseColor}-edge`, weight: selected ? 2 : 1, holes: holes.map((ring) => raised(ring, height)) });
  if (vehicle) {
    const top = points.map(([x, y]) => [cx + (x - cx) * .8, cy + (y - cy) * .47]);
    for (let i = 0; i < top.length; i++) {
      const a = top[i], b = top[(i + 1) % top.length];
      paint.polygon([[...a, roofHeight], [...b, roofHeight], [...b, height], [...a, height]],
        { fill: 'vehicle-edge' });
    }
    paint.polygon(raised(top, height), { fill: 'vehicle-roof', stroke: 'vehicle-edge', weight: .7 });
  }
  if (kind === 'greenhouse' && points.length === 4) {
    ctx.beginPath(); paint.path([[cx, points[0][1], height], [cx, points[2][1], height]], false);
    ctx.strokeStyle = paint.color('glass-edge'); ctx.stroke();
  }
}

function vegetation(ctx, paint, view, feature, selected, redraw) {
  if (feature.plantId && plantSymbol(ctx, view, feature, redraw)) return;
  const { x, y, height, width, depth, kind } = feature;
  const top = kind === 'plant' ? .85 : height;
  const low = kind === 'tree' ? height * .28 : 0;
  const { point: [px, py] } = plantMarker(view, feature);
  const [gx, gy] = view.project(x, y);
  if (kind === 'tree') {
    ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(px, py);
    ctx.lineWidth = Math.max(1.3, view.scale * width * .05);
    ctx.strokeStyle = paint.color('earth'); ctx.stroke();
  }
  if (kind === 'plant') {
    ctx.beginPath();
    ctx.arc(px, py, Math.max(3, view.scale * width * .5), 0, Math.PI * 2);
    ctx.fillStyle = paint.color(kind);
    ctx.fill();
    return;
  }
  const rings = [[.28, .54], [.47, 1], [.72, .87], [.94, .46]].map(([level, radius]) =>
    Array.from({ length: 10 }, (_, index) => {
      const angle = index * Math.PI / 5;
      return [x + Math.cos(angle) * width * radius / 2, y + Math.sin(angle) * depth * radius / 2,
        low + (top - low) * level];
    }));
  const depthAt = (point) => point[0] * view.s + point[1] * view.c;
  const faces = rings.slice(1).flatMap((ring, level) => ring.map((point, index) => {
    const next = (index + 1) % ring.length;
    return { points: [rings[level][index], rings[level][next], ring[next], point], index, level };
  }));
  faces.sort((a, b) => a.points.reduce((sum, point) => sum + depthAt(point), 0)
    - b.points.reduce((sum, point) => sum + depthAt(point), 0));
  for (const { points, index, level } of faces) {
    const fill = level === 0 || index % 4 === 1 ? `${kind}-edge`
      : index % 3 === 0 ? kind === 'tree' ? 'tree-facet' : 'grass-facet' : kind;
    paint.polygon(points, { fill });
  }
  paint.polygon(rings.at(-1), { fill: kind === 'tree' ? 'tree-facet' : 'grass-facet',
    stroke: selected ? 'select' : undefined });

}

function drawFeature2d(paint, features, selected, modeled = false) {
  for (const feature of features) {
    const { points, holes, kind, id } = feature;
    const base = kind === 'greenhouse' ? 'glass' : kind;
    const weight = id === selected ? 2.5 : featureTypes[kind].solid ? 1.25 : .9;
    const fill = modeled && (kind === 'garden' || kind === 'bed') ? `${kind}-model` : base;
    paint.polygon(points, { fill, stroke: id === selected ? 'select' : `${base}-edge`, weight, holes,
      dash: featureTypes[kind].zone ? [5, 3] : [] });
  }
}

function drawLabel(ctx, paint, view, feature, selected, canvasWidth) {
  const { id, points, kind, label, height, source, host } = feature;
  const [x, y] = centerOf(points);
  const [px, py] = view.project(x, y, height + .02);
  const zone = featureTypes[kind].zone, linear = featureTypes[kind].linear;
  const structure = featureTypes[kind].solid && !linear;
  const typeScale = view.scale;
  if (source === 'Mapped footprint' && !host && !selected) return;
  if (!selected && (feature.plantId || kind === 'plant')) return;
  if (!selected && (kind === 'shrub' || kind === 'path' || kind === 'patio') && typeScale < 11) return;
  if (!selected && !host && typeScale < 5 && !zone && !structure) return;
  const measure = linear ? `${number.format(feature.width)} m` : zone || structure ? `${number.format(areaOf(points))} m²` : '';
  ctx.font = `${selected ? 750 : 650} ${selected ? 12 : 11}px ${palette.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const [lx, ly] = [px, py - (measure ? 5 : 0) - (kind === 'shrub' ? 11 : 0)];
  const paintLine = (text, x, y) => {
    ctx.lineWidth = 3.1; ctx.strokeStyle = paint.color('text-halo'); ctx.lineJoin = 'round'; ctx.strokeText(text, x, y);
    ctx.fillStyle = paint.color('ink'); ctx.fillText(text, x, y);
  };
  if (featureTypes[kind].crown && selected) {
    const { point: [symbolX, symbolY], size } = plantMarker(view, feature);
    const half = ctx.measureText(label).width / 2 + 5;
    const x = clamp(symbolX, half, Math.max(half, canvasWidth - half));
    paintLine(label, x, Math.max(10, symbolY - size / 2 - 9));
  } else if (kind === 'shrub' && view.top) {
    const labelWidth = ctx.measureText(label).width;
    const x = Math.min(canvasWidth - labelWidth / 2 - 7, px + labelWidth / 2 + 11);
    const y = py;
    if (x > px + labelWidth / 2) {
      ctx.beginPath();
      ctx.moveTo(px + 4, py);
      ctx.lineTo(x - labelWidth / 2 - 2, y);
      ctx.lineWidth = .8;
      ctx.strokeStyle = paint.color(kind + '-edge');
      ctx.stroke();
      paintLine(label, x, y);
    }
  } else if (linear && Math.abs(feature.angle % 180) > 65) {
    ctx.save(); ctx.translate(lx + 10, ly); ctx.rotate(Math.PI / 2);
    paintLine(`${label}  ${measure}`, 0, 0); ctx.restore();
  } else {
    const y = linear && feature.y < 1 ? ly - 8 : ly;
    paintLine(linear && measure ? `${label}  ${measure}` : label, lx, y);
    if (measure && !linear) {
      ctx.font = `500 10px ${palette.font}`;
      paintLine(measure, lx, y + 13);
    }
  }
}

function drawDraft(ctx, paint, view, points, closed) {
  if (!points.length) return;
  ctx.beginPath(); paint.path(points, closed);
  ctx.setLineDash([5, 4]); ctx.lineWidth = 2; ctx.strokeStyle = paint.color('select'); ctx.stroke(); ctx.setLineDash([]);
  for (const [x, y] of points) {
    ctx.beginPath(); ctx.arc(...view.project(x, y), 4, 0, 2 * Math.PI);
    ctx.fillStyle = paint.color('select'); ctx.fill();
  }
}

function drawBalcony(ctx, paint, view, plot, balcony, mode, solar, active) {
  const { corners, center, height, minutes, space } = balcony;
  const weight = active ? 2.6 : 1.8;
  if (height == null) {
    paint.polygon(corners, { stroke: 'balcony-edge', dash: [4, 3], weight });
    return;
  }
  const direct = litAt(plot, ...center, rayFor(solar), height + .35);
  const surface = mode === 'sun' ? `sun-${exposureBand(minutes ?? 0)}` : direct ? 'balcony-sun' : 'balcony-shade';
  if (view.top) {
    paint.polygon(corners, { fill: surface, stroke: 'balcony-edge', weight });
    return;
  }
  const raised = (z, ring = corners) => ring.map(([x, y]) => [x, y, z]);
  const top = raised(height), bottom = raised(height - .18);
  for (const [first, second] of [[0, 3], [3, 2], [2, 1]]) {
    paint.polygon([bottom[first], bottom[second], top[second], top[first]], { fill: 'balcony-face', stroke: 'balcony-edge', weight: 1 });
  }
  paint.polygon(top, { fill: surface, stroke: 'balcony-edge', weight });
  const rail = height + .83;
  const outer = [corners[0], corners[3], corners[2], corners[1]];
  ctx.beginPath();
  paint.path(raised(rail, outer), false);
  for (const point of outer) paint.path(raised(height, [point]).concat(raised(rail, [point])), false);
  ctx.strokeStyle = paint.color('balcony-edge');
  ctx.lineWidth = 1.35;
  ctx.stroke();
  if (space.cover) paint.polygon(raised(height + 3.03), { fill: 'balcony-cover', stroke: 'balcony-edge' });
}

function labelBalconies(ctx, paint, view, balconies, activeId, width, height) {
  ctx.font = `700 11px ${palette.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const occupied = [];
  const sorted = [...balconies].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
  for (const balcony of sorted) {
    if (!view.top && (balcony.id !== activeId || balcony.facing[0] * view.s + balcony.facing[1] * view.c <= 0)) continue;
    const elevation = view.top ? 0 : (balcony.height ?? 0) + (balcony.space.cover ? 3.03 : .83);
    const [x, y] = view.project(...balcony.center, elevation);
    if (x < 0 || y < 0 || x > width || y > height) continue;
    const shortName = balcony.name.length > 23 ? `${balcony.name.slice(0, 22)}…` : balcony.name;
    const half = ctx.measureText(shortName).width / 2 + 5;
    const labelX = clamp(x, half, Math.max(half, width - half));
    const labelY = clamp(y - 12, 12, height - 12);
    if (occupied.some((box) => Math.abs(labelX - box.x) < half + box.half && Math.abs(labelY - box.y) < 14)) continue;
    occupied.push({ x: labelX, y: labelY, half });
    ctx.strokeStyle = paint.color('text-halo');
    ctx.lineWidth = 3.8;
    ctx.strokeText(shortName, labelX, labelY);
    ctx.fillStyle = paint.color('balcony-edge');
    ctx.fillText(shortName, labelX, labelY);
  }
}

function drawBalconyGuide(ctx, paint, guide) {
  if (!guide) return;
  const { building, record, placement } = guide;
  const level = Number.isInteger(record.space.floor) ? record.space.floor * 3 + .28 : 0;
  const raise = (point) => [...point, level];
  for (const facade of buildingFacades(building)) {
    if (facade.length < record.space.width) continue;
    const edge = [raise(facade.start), raise(facade.end)];
    ctx.beginPath();
    paint.path(edge, false);
    ctx.lineWidth = 5.2;
    ctx.strokeStyle = paint.color('text-halo');
    ctx.stroke();
    ctx.strokeStyle = paint.color('balcony-edge');
    ctx.lineWidth = placement?.facadeId === facade.id ? 4 : 2;
    ctx.setLineDash(placement?.facadeId === facade.id ? [] : [5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const marker = balconyFootprint(building, record.space, placement);
  if (marker) paint.polygon(marker.corners.map(raise), { fill: 'balcony-cover', stroke: 'balcony-edge', weight: 2 });
}

function drawPlotStreets(ctx, streets, view) {
  if (view.top) return drawStreetLines(ctx, streets, view.project, view.scale);
  if (!streets.length) return;
  const baseline = view.project(0, 0)[1];
  ctx.save();
  ctx.translate(0, baseline);
  ctx.scale(1, view.pitch);
  drawStreetLines(ctx, streets, (x, y) => {
    const [px, py] = view.project(x, y);
    return [px, (py - baseline) / view.pitch];
  }, view.scale);
  ctx.restore();
}

export function paintPlot(canvas, { plot, exposure, solar, mode, selected, inspection, draft = [], angle, pan, zoom, streets = [], balconies = [], activeBalconyId, balconyGuide, closeDraft = false, dragging, redraw }) {
  const frame = canvasSurface(canvas);
  if (!frame) return null;
  const { ctx, width, height } = frame;
  if (!palette) {
    const style = getComputedStyle(document.documentElement);
    palette = Object.fromEntries(colorKeys.map((key) => [key, style.getPropertyValue(`--${key}`).trim()]));
    palette.font = style.getPropertyValue('--font-body').trim();
  }
  const view = camera(plot, { mode, angle, pan, zoom }, width, height);
  const paint = painter(ctx, view.project);
  ctx.fillStyle = paint.color('paper'); ctx.fillRect(0, 0, width, height);
  const features = plot.features.filter(({ bounds }) => bounds.minX < plot.bounds.maxX + 14 && bounds.maxX > plot.bounds.minX - 14
    && bounds.minY < plot.bounds.maxY + 14 && bounds.maxY > plot.bounds.minY - 14)
    .map((item) => item.id === dragging?.id ? { ...dragging, points: geometryOf(dragging), holes: dragging.holes ?? [] } : item);
  const boundary = { stroke: 'boundary', dash: plot.boundaryType.startsWith('Estimated') ? [7, 5] : [], weight: 2.4 };
  if (view.top) {
    paint.polygon(plot.boundary, { fill: 'lawn' });
    if (mode === 'sun') drawExposure(ctx, paint, view, plot, exposure);
    drawGrid(ctx, width, height, view);
    drawShadows(ctx, paint, plot, solar, mode === 'sun' ? { width, height } : null);
    drawPlotStreets(ctx, streets, view);
    drawFeature2d(paint, features, selected);
    for (const feature of features) if (feature.plantId) plantSymbol(ctx, view, feature, redraw);
    const overlayOrder = [...balconies].sort((a, b) => Number(a.id === activeBalconyId) - Number(b.id === activeBalconyId));
    for (const item of overlayOrder) drawBalcony(ctx, paint, view, plot, item, mode, solar, item.id === activeBalconyId);
  } else {
    paint.polygon(plot.boundary.map(([x, y]) => [x, y, -.34]), { fill: 'earth', stroke: 'earth' });
    paint.polygon(plot.boundary, { fill: 'lawn-3d' });
    const ground = features.filter(({ kind }) => !featureTypes[kind].solid && !featureTypes[kind].crown);
    drawFeature2d(paint, ground, selected, true);
    drawShadows(ctx, paint, plot, solar);
    drawPlotStreets(ctx, streets, view);
    const depth = ({ points }) => { const [x, y] = centerOf(points); return x * view.s + y * view.c; };
    features.filter(({ kind }) => featureTypes[kind].solid || featureTypes[kind].crown)
      .sort((a, b) => depth(a) - depth(b)).forEach((feature) => {
        if (featureTypes[feature.kind].crown) vegetation(ctx, paint, view, feature, feature.id === selected, redraw);
        else {
          const attached = balconies.filter(({ host }) => host.id === feature.id)
            .sort((a, b) => (a.height ?? 0) - (b.height ?? 0));
          const farSide = ({ facing }) => facing[0] * view.s + facing[1] * view.c <= 0;
          for (const item of attached.filter(farSide)) drawBalcony(ctx, paint, view, plot, item, mode, solar, item.id === activeBalconyId);
          solid(ctx, paint, view, feature, solar, feature.id === selected);
          for (const item of attached.filter((balcony) => !farSide(balcony))) drawBalcony(ctx, paint, view, plot, item, mode, solar, item.id === activeBalconyId);
        }
      });
  }
  paint.polygon(plot.boundary, { stroke: 'boundary-halo', weight: 5 });
  paint.polygon(plot.boundary, boundary);
  if (view.top) for (const feature of features) drawLabel(ctx, paint, view, feature, feature.id === selected, width);
  else if (selected) {
    const feature = features.find(({ id }) => id === selected);
    if (feature) drawLabel(ctx, paint, view, feature, true, width);
  }
  drawStreetLabels(ctx, streets, view.project, { width, height, center: centerOf(plot.boundary), small: !view.top });
  labelBalconies(ctx, paint, view, balconies, activeBalconyId, width, height);
  drawDraft(ctx, paint, view, draft, closeDraft);
  drawBalconyGuide(ctx, paint, balconyGuide);
  if (inspection && view.top) {
    const [x, y] = view.project(...inspection);
    ctx.beginPath(); ctx.arc(x, y, 4.8, 0, Math.PI * 2);
    ctx.lineWidth = 1.9; ctx.fillStyle = paint.color('select'); ctx.strokeStyle = paint.color('text-halo'); ctx.fill(); ctx.stroke();
  }
  return view;
}
