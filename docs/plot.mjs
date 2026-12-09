import { balconyFootprint, buildingFacades, nearestFacade, clamp, clockText, dateAt, dateKey, pointInPolygon, recommendPlants } from './model.mjs?v=seasons';
import { areaOf, boundsOf, calculateExposure, centerOf, estimatedBoundary, featureTypes, geometryOf, restorePlot,
  hasGardenRoom, litAt, outlineIssue, preparePlot, rayFor, sampleInterval, zoneCells } from './plot-model.mjs?v=geocoder-resilient';
import { paintPlot, plantAtScreen } from './plot-view.mjs?v=geocoder-resilient';
import { siteStreets } from './streets.mjs?v=geocoder-resilient';
import { bindPlantDrag } from './plant-visual.mjs?v=seasons';

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const featureColor = { greenhouse: 'glass' };
const toMeters = (value) => `${number.format(value)} m`;
const toArea = (value) => `${number.format(value)} m²`;
const toHours = (minutes) => {
  const hours = Math.floor(minutes / 60), remainder = minutes % 60;
  if (!hours) return `${remainder} min`;
  return remainder ? `${hours} h ${remainder} min` : `${hours} h`;
};
const rounded = (value) => Math.round(value * 100) / 100;
const locationKey = (site) => `sunshader.property.v1.${site.lat.toFixed(5)},${site.lon.toFixed(5)}`;
const readablePoints = (points) => points.map(([x, y]) => `${rounded(x)}, ${rounded(y)}`).join('\n');

function parsePoints(text) {
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim());
  const points = lines.map((line) => line.trim().split(/\s*[,;]\s*|\s+/).map((part) => part ? Number(part) : NaN));
  if (points.length > 3 && points.at(-1).every((part, i) => part === points[0][i])) points.pop();
  return points;
}
function el(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function button(text, onClick) {
  const element = el('button', text, 'outline');
  element.type = 'button';
  element.addEventListener('click', onClick);
  return element;
}
function validFeature(feature) {
  if (!feature || !Object.hasOwn(featureTypes, feature.kind) || typeof feature.id !== 'string'
      || typeof feature.label !== 'string' || !Number.isFinite(feature.height) || feature.height < 0 || feature.height > 900) return false;
  if (feature.points) return Array.isArray(feature.points) && feature.points.length >= 3
    && feature.points.every((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite));
  return [feature.x, feature.y, feature.width, feature.depth, feature.angle ?? 0].every(Number.isFinite)
    && feature.width > 0 && feature.depth > 0;
}
function loadPlot(site) {
  try {
    const source = JSON.parse(localStorage.getItem(locationKey(site)));
    if (source && Array.isArray(source.boundary) && !outlineIssue(source.boundary)
      && typeof source.boundaryType === 'string' && Array.isArray(source.features) && source.features.length <= 280
      && source.features.every(validFeature)) return restorePlot(site, source);
  } catch { /* The mapped plan is available when browser storage is disabled. */ }
  return restorePlot(site);
}

export function mountPlot({ changeDate, changeTime, toggleTime, editBalcony, placeBalcony, onExposure, onBuildings }) {
  const canvas = $('plot-canvas');
  const map = $('plot-map');
  const featureDialog = $('plot-feature-dialog');
  const boundaryDialog = $('plot-boundary-dialog');
  const presets = [...document.querySelectorAll('[data-plot-date]')];
  const viewButtons = [...document.querySelectorAll('[data-plot-view]')];
  const editorType = $('plot-feature-type');
  const state = { mode: 'sun', pan: [0, 0], zoom: 1, angle: -.22, selected: null, operation: null, inspection: null, balconyEditing: false };
  let study, plot, prepared, exposure, currentKey, painterView, pointer, editor, worker, removed, lastSolar, lastMinute = 840;
  let requestID = 0, pending = 0, loaded = false, exposureError = false;
  let deckSolids = [], balconyRoofs = {}, balconyKey = '';
  const feature = () => plot.features.find(({ id }) => id === state.selected);
  const status = (text) => { $('plot-message').textContent = text; };
  const featureBounds = (item) => boundsOf(geometryOf(item));
  const isZone = (item) => item && featureTypes[item.kind].zone;

  function queuePaint() {
    if (pending || !prepared) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      painterView = paintPlot(canvas, { plot: prepared, mode: state.mode, selected: state.selected, exposure, solar: lastSolar,
        inspection: state.inspection, draft: state.operation?.points ?? [], dragging: pointer?.preview, redraw: queuePaint, angle: state.angle, pan: state.pan, zoom: state.zoom,
        streets: $('plot-street-layer').checked ? siteStreets(study.site) : [],
        balconies: study.plotBalconies, activeBalconyId: study.balconyId,
        balconyGuide: state.balconyEditing && study.balconyBuilding
          ? { record: study.selectedBalcony, building: study.balconyBuilding, placement: pointer?.balconyPreview } : null,
        closeDraft: Boolean(state.operation?.adjusting) });
      if (!painterView) return;
      const { scale, s, c, top } = painterView;
      const distance = scale > 28 ? 2 : scale > 8 ? 5 : scale > 4 ? 10 : scale > 2 ? 20 : 50;
      $('plot-scale').textContent = `${distance} m`;
      $('plot-scale').style.width = `${scale * distance * (top ? 1 : Math.hypot(c, s * .65))}px`;
      map.style.setProperty('--north-rotation', `${Math.atan2(s, c * (top ? 1 : .65)) * 180 / Math.PI}deg`);
    });
  }
  function mode(value, reset = false) {
    state.mode = value;
    if (reset) fit();
    map.dataset.mode = value;
    $('plot-rotate').hidden = value !== '3d';
    $('plot-legend').hidden = value !== 'sun';
    for (const control of viewButtons) control.setAttribute('aria-pressed', String(control.dataset.plotView === value));
    summary();
    queuePaint();
  }
  function fit() {
    state.pan = [0, 0];
    state.zoom = 1;
    state.angle = -.22;
    queuePaint();
  }
  function zoom(factor) {
    state.zoom = clamp(state.zoom * factor, .5, 6);
    queuePaint();
  }
  function syncOperation() {
    const active = state.operation;
    $('plot-mode-bar').hidden = !active;
    $('plot-finish').hidden = !active?.points;
    $('plot-finish').disabled = Boolean(active?.points && active.points.length < 3);
    $('plot-undo').hidden = !active?.points?.length || active.adjusting;
    if (!active) return;
    $('plot-mode-instruction').textContent = active.kind === 'move' ? `Click the new center of ${active.item.label}.`
      : active.kind === 'plant' ? `Click open ground for ${active.plant.name}.`
      : active.kind === 'place-feature' ? `Click on the map to place ${active.item.label}.`
      : active.adjusting ? 'Drag the corners into position, then finish the outline.'
      : `Click perimeter corners in order. ${active.points.length} placed.`;
  }
  function startOperation(operation) {
    showBalconyEditor(false);
    state.operation = { ...operation, previousMode: state.mode };
    mode('plan', state.mode === '3d');
    syncOperation();
    canvas.focus({ preventScroll: true });
  }
  function save() {
    try {
      localStorage.setItem(locationKey(study.site), JSON.stringify(plot));
      return true;
    } catch { return false; }
  }
  const visibleFeature = (feature) => plot.showMapped !== false || feature.source !== 'Mapped footprint';
  function analysisPlot() {
    return { ...plot, features: plot.features.filter(visibleFeature), balconySolids: deckSolids, balconyRoofs };
  }
  function showBalconyEditor(open) {
    state.balconyEditing = open;
    $('plot-balcony-editor').hidden = !open;
    queuePaint();
  }
  $('plot-balcony-done').addEventListener('click', () => showBalconyEditor(false));
  function syncManual() {
    $('plot-manual').setAttribute('aria-pressed', String(Boolean(plot.manual)));
    $('plot-manual-tools').hidden = !plot.manual;
    $('plot-mapped').checked = plot.showMapped !== false;
  }
  $('plot-manual').addEventListener('click', () => {
    plot.manual = !plot.manual;
    save();
    syncManual();
  });
  $('plot-mapped').addEventListener('change', (event) => {
    plot.showMapped = event.target.checked;
    state.selected = null;
    changed(plot.showMapped ? 'Mapped buildings shown.' : 'Manual objects and boundary shown.');
  });
  $('plot-adjust-boundary').addEventListener('click', () => {
    startOperation({ kind: 'boundary', points: plot.boundary.map(([x, y]) => [x, y]), adjusting: true });
  });
  $('plot-draw-boundary').addEventListener('click', () => startOperation({ kind: 'boundary', points: [] }));
  function streetControls() {
    const site = study.site;
    const show = $('plot-street-layer').checked && (site.streetsUnavailable || site.streetsPartial);
    $('plot-street-status').hidden = !show;
    $('street-retry').hidden = !show;
    $('street-source').textContent = show
      ? site.streetsUnavailable ? 'Street data is temporarily unavailable.' : 'Some street data is missing.' : '';
  }
  function changed(message) {
    prepared = preparePlot(analysisPlot());
    currentKey = null;
    state.inspection = null;
    let detail = message;
    if (!save()) detail += ' Browser storage is unavailable, so these changes will last for this visit.';
    status(detail);
    calculate();
    roster();
    queuePaint();
    onBuildings?.(buildings());
  }
  function updateSource() {
    $('plot-source').textContent = plot.boundaryType;
  }
  function summary() {
    if (!plot) return;
    updateSource();
    const shape = plot.boundary;
    const open = exposure?.cells ?? [];
    const sunny = open.filter(({ minutes }) => minutes >= 360).length;
    const metrics = [['Plot area', toArea(areaOf(shape))], ['Ground with 6+ h', open.length ? `${Math.round(sunny / open.length * 100)}%` : exposureError ? 'Unavailable' : 'Pending']];
    if (exposure && !open.length) metrics[1][1] = 'No open cells';
    $('plot-summary').replaceChildren(...metrics.map(([label, value]) => {
      const line = el('p'); line.append(el('span', label), el('strong', value)); return line;
    }));
    $('plot-view-title').textContent = { plan: 'Scaled site plan', sun: 'Daily sun exposure', '3d': '3D shadow study' }[state.mode];
    $('plot-resolution').textContent = state.mode === 'plan' ? 'Grid in meters. Drag plants to move them.'
      : state.mode === '3d' ? 'Drag plants to move them. Drag the ground to rotate.'
      : exposure ? `${number.format(exposure.step)} m grid · ${sampleInterval}-minute intervals`
      : exposureError ? 'Could not calculate direct sun' : 'Calculating direct sun…';
    updateReading();
    const count = study.plotBalconies?.length ?? 0;
    canvas.setAttribute('aria-label', `${$('plot-view-title').textContent}. ${toArea(areaOf(shape))}. ${prepared.features.length} site features. ${count} placed ${count === 1 ? 'balcony' : 'balconies'}.`);
  }
  function updateReading() {
    const point = state.inspection;
    if (!point) {
      $('plot-selected-reading').textContent = 'Select open ground to read its exposure.';
      return;
    }
    const daily = nearestCell(point);
    if (!daily) {
      $('plot-selected-reading').textContent = exposure ? 'No open-ground reading here.' : 'Calculating exposure at this spot…';
      return;
    }
    const current = rayFor(lastSolar);
    const light = lastSolar ? current && litAt(prepared, ...point, current) ? 'Direct sun' : 'Shade' : 'Local time skipped';
    $('plot-selected-reading').textContent = `${toHours(daily.minutes)} daily · ${light} at ${clockText(lastMinute)}`;
  }
  function nearestCell(point) {
    if (!exposure || !pointInPolygon(point, plot.boundary)) return null;
    const [x, y] = point;
    return exposure.cells.find((cell) => Math.abs(cell.x - x) <= exposure.step / 2 && Math.abs(cell.y - y) <= exposure.step / 2) ?? null;
  }
  function scheduleResult(result, generation) {
    if (generation !== requestID) return;
    exposure = result;
    onExposure?.(result, prepared);
    summary();
    showDetails();
    queuePaint();
  }
  function calculate() {
    const key = dateKey(study.date);
    if (currentKey === key) return;
    currentKey = key;
    const generation = ++requestID;
    exposure = null;
    onExposure?.(null, prepared);
    exposureError = false;
    summary();
    showDetails();
    const site = { lat: study.site.lat, lon: study.site.lon, timezone: study.site.timezone };
    const date = study.date;
    const snapshot = analysisPlot();
    const fallback = () => {
      if (generation !== requestID) return;
      try { scheduleResult(calculateExposure(snapshot, date, site), generation); }
      catch {
        exposureError = true;
        summary();
        showDetails();
        status('Direct sun could not be calculated for this outline. Check the boundary dimensions.');
      }
    };
    if (typeof Worker === 'function') {
      worker?.terminate();
      try {
        worker = new Worker(new URL('./plot-worker.mjs?v=geocoder-resilient', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
          if (data.error) fallback();
          else scheduleResult(data.result, data.id);
        };
        worker.onerror = fallback;
        worker.postMessage({ id: generation, plot: snapshot, date: date.getTime(), site });
        return;
      } catch { /* Some embedded browsers disable module workers. */ }
    }
    setTimeout(fallback, 16);
  }
  function positions() {
    if (state.inspection) {
      const found = nearestCell(state.inspection);
      if (found) return [found];
      return [];
    }
    return isZone(feature()) ? zoneCells(exposure, feature(), prepared) : [];
  }
  function showDetails() {
    const panel = $('plot-feature-detail');
    const item = state.selected ? feature() : null;
    const active = panel.contains(document.activeElement) ? document.activeElement?.textContent : null;
    panel.replaceChildren(el('h4', item?.label ?? (state.inspection ? 'Selected spot' : 'Find a planting spot')));
    if (item) {
      const measure = featureTypes[item.kind].linear ? toMeters(item.width) : toArea(areaOf(geometryOf(item)));
      const text = `${featureTypes[item.kind].label} · ${measure}${item.height ? ` · ${toMeters(item.height)} high` : ''}`;
      panel.append(el('p', text, 'plot-detail-metric'), el('p', item.source));
      const actions = el('div', null, 'plot-detail-actions');
      actions.append(button('Edit', () => openEditor(item)), button('Move on map', () => startOperation({ kind: 'move', item })),
        button('Remove', () => {
          removed = { item, index: plot.features.indexOf(item) };
          plot.features.splice(removed.index, 1);
          state.selected = null;
          changed(`Removed ${item.label} from the plot model.`);
        }));
      panel.append(actions);
    } else if (!state.inspection) {
      panel.append(el('p', 'Select a garden zone for its light range and plant suggestions. Click open ground to inspect a single spot.'));
      if (removed) panel.append(button('Undo removal', () => {
        plot.features.splice(removed.index, 0, removed.item);
        state.selected = removed.item.id;
        const name = removed.item.label;
        removed = null;
        changed(`Restored ${name}.`);
      }));
    } else {
      panel.append(el('p', `${toMeters(state.inspection[0])} east · ${toMeters(state.inspection[1])} south`));
    }
    if (state.inspection || isZone(item)) {
      const cells = positions();
      if (!exposure) panel.append(el('p', exposureError ? 'Sun exposure is unavailable for this outline.' : 'Calculating exposure for this area…'));
      else if (!cells.length) panel.append(el('p', 'This area has no sampled open ground.'));
      else {
        const values = cells.map(({ minutes }) => minutes);
        const low = Math.min(...values), high = Math.max(...values);
        const reading = low === high ? toHours(low) : `${toHours(low)} to ${toHours(high)}`;
        panel.append(el('p', `${reading} of direct sun`, 'plot-detail-metric'));
        if (isZone(item) && !state.inspection) {
          const { minX, minY, maxX, maxY } = featureBounds(item);
          suggestions(panel, cells, { width: maxX - minX, depth: maxY - minY, garden: true });
        } else suggestions(panel, cells, { width: 1.1, depth: 1.1, garden: true });
      }
    }
    if (active) [...panel.querySelectorAll('button')].find((control) => control.textContent === active)?.focus({ preventScroll: true });
  }
  function suggestions(panel, cells, space) {
    // Existing plant preferences use one center reading followed by the candidate planting positions.
    const ranked = recommendPlants([0, ...cells.map(({ minutes }) => minutes)], study.site.climate, study.date, space)
      .filter(({ suitable }) => suitable).slice(0, 3);
    if (!ranked.length) {
      panel.append(el('p', 'No catalog plants match the light and available temperature guidance for this date.'));
      return;
    }
    const list = el('ul', null, 'plot-plant-list');
    for (const plant of ranked) {
      const available = ({ x, y }) => hasGardenRoom(prepared, x, y, plant.spread ?? plant.pot);
      const point = plant.options.find(({ index, penalty }) => penalty <= .25 && available(cells[index]));
      const line = el('li');
      const name = el('div'); name.append(el('strong', plant.name), el('span', point ? `${toHours(cells[point.index].minutes)} at suggested spot` : 'Drag to an open spot'));
      function dropPoint(event) {
        if (!event || !painterView || state.mode === '3d') return null;
        const bounds = canvas.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return null;
        return painterView.unproject(...canvasPoint(event)).map(rounded);
      }
      const control = el('button', 'Place', 'outline plot-place-plant');
      control.type = 'button';
      control.setAttribute('aria-label', `Place ${plant.name}`);
      control.disabled = plot.features.length >= 280;
      bindPlantDrag(control, plant.id, {
        choose() {
          if (!point) { status('Drag to a different open spot on the map.'); return; }
          const { x, y } = cells[point.index];
          placeGardenPlant(plant, x, y);
        },
        highlight: (event) => map.classList.toggle('plant-drop-target', Boolean(dropPoint(event))),
        drop(event) {
          const point = dropPoint(event);
          if (point) placeGardenPlant(plant, ...point);
          else if (state.mode === '3d') status('Switch to a 2D view to drag a plant onto the map.');
        },
      });
      line.append(name, control); list.append(line);
    }
    panel.append(list);
  }
  function focusFeature(id) {
    [...$('plot-feature-list').children].find((entry) => entry.dataset.feature === id)?.focus({ preventScroll: true });
  }
  function roster() {
    const list = $('plot-feature-list');
    const offset = list.scrollTop, focusId = document.activeElement?.dataset.feature;
    const visible = plot.features.filter(visibleFeature);
    $('plot-count').textContent = `${visible.length} on plan`;
    list.replaceChildren(...visible.map((item) => {
      const control = el('button'); control.type = 'button'; control.dataset.feature = item.id;
      control.setAttribute('aria-pressed', String(state.selected === item.id));
      const swatch = el('span', null, 'plot-key'); swatch.style.setProperty('--feature-color', `var(--plot-${featureColor[item.kind] ?? item.kind})`);
      const measure = item.kind === 'plant' ? 'Plant' : featureTypes[item.kind].linear ? toMeters(item.width)
        : featureTypes[item.kind].crown ? toMeters(item.height) : toArea(areaOf(geometryOf(item)));
      control.append(swatch, el('span', item.label), el('span', measure));
      control.addEventListener('click', () => selectItem(item.id, true));
      return control;
    }));
    if (!visible.length) list.append(el('p', 'Add buildings, trees or garden zones to this plan.'));
    list.scrollTop = offset;
    if (focusId) focusFeature(focusId);
    showDetails();
  }
  function balconyRoster() {
    const list = $('plot-balcony-list');
    const overlays = study.plotBalconies ?? [];
    $('plot-balconies').hidden = !overlays.length;
    const focus = list.contains(document.activeElement) ? document.activeElement?.dataset.balcony : null;
    list.replaceChildren(...overlays.map(({ id, name, space, minutes }) => {
      const row = el('button');
      row.type = 'button';
      row.dataset.balcony = id;
      row.setAttribute('aria-label', `Edit ${name} in the balcony study`);
      const marker = el('span', null, 'plot-key plot-balcony-key');
      const detail = minutes == null ? 'Set floor' : `Floor ${space.floor} · ${toHours(minutes)} sun`;
      row.append(marker, el('span', name), el('span', detail));
      row.addEventListener('click', () => editBalcony(id));
      return row;
    }));
    if (focus) [...list.children].find(({ dataset }) => dataset.balcony === focus)?.focus({ preventScroll: true });
  }
  function selectItem(id, focused = false) {
    state.selected = id;
    state.inspection = null;
    roster();
    summary();
    queuePaint();
    if (focused) focusFeature(id);
  }
  function setShape(polygon) {
    for (const label of featureDialog.querySelectorAll('[data-plot-shape]')) {
      const hidden = label.dataset.plotShape === 'polygon' ? !polygon : polygon;
      label.hidden = hidden;
      label.querySelector('input,textarea').disabled = hidden;
    }
    $('plot-feature-hint').textContent = polygon ? 'Enter ordered perimeter corners, one east/south pair per line.'
      : 'Coordinates are relative to the plan origin. Enter a tree’s approximate canopy width and overall height.';
  }
  function setEditorValues(item) {
    const [x, y] = item.points ? centerOf(item.points) : [item.x, item.y];
    $('plot-feature-name').value = item.label;
    editorType.value = item.kind;
    $('plot-x').value = rounded(x);
    $('plot-y').value = rounded(y);
    $('plot-width').value = rounded(item.width ?? featureBounds(item).maxX - featureBounds(item).minX);
    $('plot-depth').value = rounded(item.depth ?? featureBounds(item).maxY - featureBounds(item).minY);
    $('plot-height').value = item.height;
    $('plot-angle').value = item.angle ?? 0;
    $('plot-feature-points').value = item.points ? readablePoints(item.points) : '';
    setShape(Boolean(item.points));
  }
  function openEditor(item, reopen = false) {
    if (plot.features.length >= 280 && !item.id) return status('The plan has reached 280 features. Remove one before adding another.');
    if (!reopen) editor = item;
    $('plot-feature-title').textContent = editor.id ? `Edit ${editor.label}` : 'Add feature';
    $('plot-feature-error').textContent = '';
    setEditorValues(item);
    $('plot-feature-place').hidden = Boolean(editor.id);
    featureDialog.showModal();
  }
  function draftItem() {
    return { kind: editorType.value, label: $('plot-feature-name').value.trim(),
      x: +$('plot-x').value, y: +$('plot-y').value, width: +$('plot-width').value, depth: +$('plot-depth').value,
      height: +$('plot-height').value, angle: +$('plot-angle').value };
  }
  for (const [kind, { label }] of Object.entries(featureTypes)) {
    const option = el('option', label); option.value = kind; editorType.append(option);
  }
  editorType.addEventListener('change', () => {
    const type = featureTypes[editorType.value];
    const [w, d, h] = type.dimensions;
    if (!editor.id) {
      $('plot-feature-name').value = type.label;
      $('plot-width').value = w; $('plot-depth').value = d;
    }
    $('plot-height').value = h;
    if ((type.crown || type.linear) && !$('plot-feature-points').disabled) setShape(false);
  });
  $('plot-add').addEventListener('click', () => {
    const [x, y] = state.inspection ?? centerOf(plot.boundary);
    openEditor({ label: 'Planting bed', kind: 'bed', x, y, width: 6, depth: 3, height: 0, angle: 0 });
  });
  $('plot-feature-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const draft = draftItem();
    const pointInput = $('plot-feature-points');
    const points = pointInput.disabled ? null : editor.points && pointInput.value === readablePoints(editor.points) ? editor.points : parsePoints(pointInput.value);
    const error = !draft.label ? 'Give the feature a name.' : points ? outlineIssue(points) : '';
    $('plot-feature-error').textContent = error;
    if (error) return;
    const { id = crypto.randomUUID(), holes, minHeight, host, plantId } = editor;
    const item = { ...draft, id, host, plantId, source: editor.source === 'Mapped footprint' ? 'Edited mapped footprint' : 'User-defined feature' };
    if (points) item.points = points;
    if (points === editor.points && holes?.length) item.holes = holes;
    if (minHeight > 0 && minHeight < item.height && featureTypes[item.kind].solid) item.minHeight = minHeight;
    const index = plot.features.findIndex((feature) => feature.id === id);
    if (index >= 0) plot.features.splice(index, 1, item);
    else plot.features.push(item);
    featureDialog.close();
    state.selected = id;
    changed(`${index < 0 ? 'Added' : 'Updated'} ${item.label}.`);
    focusFeature(id);
  });
  $('plot-feature-place').addEventListener('click', () => {
    const item = draftItem();
    if (!item.label || !item.width || !item.depth || !featureDialog.querySelector('form').reportValidity()) return;
    featureDialog.close();
    startOperation({ kind: 'place-feature', item });
  });
  $('plot-feature-draw').addEventListener('click', () => {
    const item = draftItem();
    if (featureTypes[item.kind].crown || featureTypes[item.kind].linear) {
      $('plot-feature-error').textContent = 'Use the center, dimensions and rotation to model a tree, shrub, plant or hedge.';
      return;
    }
    const pointInput = $('plot-feature-points');
    const returnOutline = pointInput.disabled ? null : pointInput.value;
    featureDialog.close();
    startOperation({ kind: 'feature', points: [], item, returnOutline });
  });
  $('plot-boundary').addEventListener('click', () => {
    $('plot-boundary-points').value = readablePoints(plot.boundary);
    $('plot-boundary-error').textContent = '';
    boundaryDialog.showModal();
  });
  $('plot-boundary-draw').addEventListener('click', () => {
    boundaryDialog.close();
    startOperation({ kind: 'boundary', points: [] });
  });
  function setBoundary(points, label) {
    plot.boundary = points;
    plot.boundaryType = label;
    fit();
    changed('Plot boundary updated. Sun exposure is recalculated inside the new outline.');
  }
  $('plot-boundary-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const value = $('plot-boundary-points').value;
    const points = value === readablePoints(plot.boundary) ? plot.boundary : parsePoints(value);
    const issue = outlineIssue(points);
    $('plot-boundary-error').textContent = issue;
    if (issue) return;
    boundaryDialog.close();
    setBoundary(points, 'User-entered boundary');
  });
  $('plot-finish').addEventListener('click', () => {
    const operation = state.operation;
    const error = outlineIssue(operation.points);
    if (error) { status(error); $('plot-mode-instruction').textContent = error; return; }
    state.operation = null;
    syncOperation();
    mode(operation.previousMode, operation.previousMode === '3d');
    if (operation.kind === 'boundary') setBoundary(operation.points, 'User-drawn boundary');
    else openEditor({ ...operation.item, points: operation.points }, true);
  });
  $('plot-undo').addEventListener('click', () => { state.operation?.points.pop(); syncOperation(); queuePaint(); });
  const cancel = () => {
    const operation = state.operation;
    state.operation = null; syncOperation();
    if (operation) mode(operation.previousMode, operation.previousMode === '3d');
    if (operation?.kind === 'feature') {
      openEditor(operation.item, true);
      if (operation.returnOutline !== null) {
        setShape(true);
        $('plot-feature-points').value = operation.returnOutline;
      }
    }
  };
  $('plot-cancel').addEventListener('click', cancel);
  for (const control of viewButtons) control.addEventListener('click', () => {
    if (state.operation) return;
    mode(control.dataset.plotView, state.mode !== control.dataset.plotView && (state.mode === '3d' || control.dataset.plotView === '3d'));
  });
  $('plot-street-layer').addEventListener('change', () => { streetControls(); queuePaint(); });
  $('plot-zoom-in').addEventListener('click', () => zoom(1.25));
  $('plot-zoom-out').addEventListener('click', () => zoom(.8));
  $('plot-rotate').addEventListener('click', () => { state.angle += Math.PI / 6; queuePaint(); });
  $('plot-reset-view').addEventListener('click', fit);
  canvas.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.operation) { cancel(); return; }
    if (event.key === 'Escape' && state.balconyEditing) { showBalconyEditor(false); return; }
    const directions = { ArrowLeft: [28, 0], ArrowRight: [-28, 0], ArrowUp: [0, 28], ArrowDown: [0, -28] };
    if (event.key in directions) {
      const [x, y] = directions[event.key]; state.pan = [state.pan[0] + x, state.pan[1] + y];
    } else if (event.key === '+') zoom(1.25);
    else if (event.key === '-') zoom(.8);
    else if (event.key === 'Home') fit();
    else return;
    event.preventDefault(); queuePaint();
  });
  function featureAt(point) {
    const candidates = prepared.features.filter(({ points, holes }) => pointInPolygon(point, points)
      && !holes.some((ring) => pointInPolygon(point, ring)));
    candidates.sort((a, b) => areaOf(a.points) - areaOf(b.points));
    return candidates[0];
  }
  function buildings() {
    if (!plot) return [];
    return plot.features.filter(({ kind, height }) => height > 0 && featureTypes[kind].solid)
      .map((item) => ({ id: item.id, label: item.label, polygon: geometryOf(item),
        holes: item.holes ?? [], height: item.height, minHeight: item.minHeight, host: item.host, visible: visibleFeature(item),
        canHaveBalcony: !item.incomplete && (item.kind === 'house' || item.kind === 'garage') }));
  }
  function placeGardenPlant(plant, x, y) {
    const spread = plant.spread ?? plant.pot;
    if (!hasGardenRoom(prepared, x, y, spread)) {
      status(`${plant.name} needs ${number.format(spread)} m of clear space inside the outline.`);
      if (state.operation?.kind === 'plant') $('plot-mode-instruction').textContent = 'Choose a spot with enough clear ground.';
      return;
    }
    if (plot.features.length >= 280) { status('Remove a feature to make room for a new plant.'); return; }
    const operation = state.operation;
    if (operation?.kind === 'plant') {
      state.operation = null;
      syncOperation();
      mode(operation.previousMode, operation.previousMode === '3d');
    }
    const marker = { id: crypto.randomUUID(), kind: plant.kind, plantId: plant.id, label: plant.name,
      x, y, width: spread, depth: spread, height: plant.height ?? 0, angle: 0, source: 'Placed plant' };
    plot.features.push(marker);
    state.selected = marker.id;
    changed(`Placed ${plant.name}.`);
    focusFeature(marker.id);
  }
  function translated(item, dx, dy) {
    const translate = (points) => points.map(([x, y]) => [rounded(x + dx), rounded(y + dy)]);
    if (item.points) return { ...item, points: translate(item.points), holes: item.holes?.map(translate) };
    return { ...item, x: rounded(item.x + dx), y: rounded(item.y + dy) };
  }
  function move(item, preview) {
    if (featureTypes[item.kind].crown && !hasGardenRoom(prepared, preview.x, preview.y, Math.max(item.width, item.depth), item.id)) {
      status('Move the plant to open ground with enough room inside the boundary.');
      queuePaint();
      return false;
    }
    Object.assign(item, preview);
    if (item.source === 'Mapped footprint') item.source = 'Edited mapped footprint';
    state.selected = item.id;
    changed(`Moved ${item.label}.`);
    focusFeature(item.id);
    return true;
  }
  function hit(pixel) {
    if (!painterView) return;
    const visiblePlant = plantAtScreen(painterView, prepared.features, pixel);
    if (state.mode === '3d') {
      if (visiblePlant) selectItem(visiblePlant.id);
      return;
    }
    const at = painterView.unproject(...pixel).map(rounded);
    const operation = state.operation;
    if (operation?.points) {
      if (!operation.adjusting && operation.points.length < 100) operation.points.push(at);
      syncOperation(); queuePaint(); return;
    }
    if (operation?.kind === 'place-feature') {
      const item = { ...operation.item, id: crypto.randomUUID(), x: at[0], y: at[1], source: 'User-defined feature' };
      if (!geometryOf(item).every((point) => pointInPolygon(point, plot.boundary))) {
        $('plot-mode-instruction').textContent = 'Choose a spot where the object fits inside the boundary.';
        return;
      }
      plot.features.push(item);
      state.selected = item.id;
      state.operation = null;
      syncOperation();
      mode(operation.previousMode);
      changed(`Placed ${item.label}.`);
      return;
    }
    if (operation?.kind === 'plant') { placeGardenPlant(operation.plant, ...at); return; }
    if (operation?.kind === 'move') {
      const { item } = operation;
      const [x, y] = centerOf(geometryOf(item));
      if (move(item, translated(item, at[0] - x, at[1] - y))) {
        state.operation = null;
        syncOperation();
        mode(operation.previousMode);
      }
      return;
    }
    const target = visiblePlant ?? featureAt(at);
    if (target) { selectItem(target.id); return; }
    state.selected = null;
    state.inspection = pointInPolygon(at, prepared.boundary) ? at : null;
    roster(); summary(); queuePaint();
  }
  function canvasPoint(event) {
    const bounds = canvas.getBoundingClientRect();
    return [event.clientX - bounds.left, event.clientY - bounds.top];
  }
  function balconyPosition(view, pixel) {
    if (!view || !state.balconyEditing || state.operation || !study.balconyBuilding) return null;
    const { balconyBuilding, selectedBalcony: { space } } = study;
    const level = Number.isInteger(space.floor) ? space.floor * 3 + .28 : 0;
    const point = view.unproject(...pixel, level);
    const facades = buildingFacades(balconyBuilding);
    const candidate = nearestFacade(facades, point, space.width, Math.max(19 / (view.scale * view.pitch), .6));
    return candidate ? { ...candidate, buildingId: balconyBuilding.id } : null;
  }
  function cornerAt(pixel) {
    const points = state.operation?.points;
    if (!points || !painterView) return -1;
    return points.findIndex((point) => {
      const [x, y] = painterView.project(...point);
      return Math.hypot(x - pixel[0], y - pixel[1]) <= 10;
    });
  }
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointer) return;
    let target;
    const pixel = canvasPoint(event);
    let balcony = balconyPosition(painterView, pixel);
    if (!balcony && painterView && state.balconyEditing && !state.operation && study.balconyBuilding) {
      const { space, placement } = study.selectedBalcony;
      const footprint = balconyFootprint(study.balconyBuilding, space, placement);
      const level = Number.isInteger(space.floor) ? space.floor * 3 + .28 : 0;
      if (footprint && pointInPolygon(painterView.unproject(...pixel, level), footprint.corners)) balcony = placement;
    }
    const corner = cornerAt(pixel);
    if (painterView && !state.operation && !balcony) {
      const plant = plantAtScreen(painterView, prepared.features, pixel);
      const hit = plant ?? (state.mode !== '3d' ? featureAt(painterView.unproject(...pixel)) : null);
      if (hit && (hit.source !== 'Mapped footprint' || hit.id === state.selected)) target = plot.features.find(({ id }) => id === hit.id);
    }
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, pan: [...state.pan], angle: state.angle,
      view: painterView, origin: painterView?.unproject(...pixel), target, preview: null, moved: false,
      balcony, balconyPreview: balcony, corner, originalCorner: corner >= 0 ? state.operation.points[corner] : null };
    canvas.setPointerCapture(event.pointerId);
    if (balcony) queuePaint();
  });
  function dragPosition(drag, event) {
    const [x, y] = drag.view.unproject(...canvasPoint(event));
    return translated(drag.target, x - drag.origin[0], y - drag.origin[1]);
  }
  canvas.addEventListener('pointermove', (event) => {
    if (!pointer && painterView && !state.operation && event.pointerType === 'mouse') {
      map.classList.toggle('plant-hover', Boolean(plantAtScreen(painterView, prepared.features, canvasPoint(event))));
    }
    if (pointer?.id !== event.pointerId || state.operation && pointer.corner < 0) return;
    const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
    if (!pointer.moved && Math.hypot(dx, dy) < 5) return;
    pointer.moved = true;
    map.classList.add('dragging');
    if (pointer.corner >= 0) {
      state.operation.points[pointer.corner] = pointer.view.unproject(...canvasPoint(event)).map(rounded);
    } else if (pointer.balcony) {
      pointer.balconyPreview = balconyPosition(pointer.view, canvasPoint(event));
    } else if (pointer.target && pointer.view) {
      pointer.preview = dragPosition(pointer, event);
      state.selected = pointer.target.id;
      state.inspection = null;
    } else if (state.mode === '3d') state.angle = pointer.angle + dx / 180;
    else state.pan = [pointer.pan[0] + dx, pointer.pan[1] + dy];
    queuePaint();
  });
  function endPointer(event) {
    if (pointer?.id !== event.pointerId) return;
    const drag = pointer;
    pointer = null;
    map.classList.remove('dragging');
    if (drag.corner >= 0) {
      if (event.type !== 'pointerup' && state.operation?.points) state.operation.points[drag.corner] = drag.originalCorner;
      queuePaint();
      return;
    }
    if (event.type !== 'pointerup') { queuePaint(); return; }
    if (drag.balcony) {
      const placement = balconyPosition(drag.view, canvasPoint(event));
      if (placement) placeBalcony(placement);
      else queuePaint();
      return;
    }
    if (drag.target && drag.preview) move(drag.target, dragPosition(drag, event));
    else if (!drag.moved) hit(canvasPoint(event));
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('lostpointercapture', endPointer);
  canvas.addEventListener('pointerleave', () => map.classList.remove('plant-hover'));

  $('plot-time').addEventListener('input', (event) => changeTime(+event.target.value));
  $('plot-play').addEventListener('click', toggleTime);
  for (const preset of presets) preset.addEventListener('click', () => {
    const [month, day] = preset.dataset.plotDate.split('-').map(Number);
    changeDate(dateAt(study.date.getUTCFullYear(), month - 1, day));
  });
  new ResizeObserver(queuePaint).observe(canvas);
  return {
    buildings,
    openBalcony() {
      if (state.operation) {
        status('Finish or cancel the current map edit before placing a balcony.');
        return;
      }
      showBalconyEditor(true);
      $('plot-balcony-editor').scrollIntoView({ block: 'nearest' });
      canvas.focus({ preventScroll: true });
    },
    beginPlant(plant) {
      startOperation({ kind: 'plant', plant });
      document.getElementById('property').scrollIntoView({ block: 'start' });
    },
    refreshStreets() {
      if (!plot) return;
      streetControls();
      const site = study.site;
      if (plot.boundaryType.startsWith('Estimated') && !site.streetsUnavailable && !site.streetsPartial) {
        const updated = estimatedBoundary(site, plot.features.find(({ host }) => host));
        if (JSON.stringify(plot.boundary) !== JSON.stringify(updated)) {
          plot.boundary = updated;
          prepared = preparePlot(analysisPlot());
          currentKey = null;
          calculate();
        }
      }
      queuePaint();
    },
    update(next) {
      const volumes = next.deckSolids ?? [];
      const roofs = next.balconyRoofs ?? {};
      const nextBalconyKey = JSON.stringify([volumes, roofs]);
      if (!loaded || study.site !== next.site) {
        pointer = null;
        map.classList.remove('dragging');
        plot = loadPlot(next.site);
        deckSolids = volumes;
        balconyRoofs = roofs;
        balconyKey = nextBalconyKey;
        prepared = preparePlot(analysisPlot());
        loaded = true;
        state.selected = null;
        state.inspection = null;
        state.operation = null;
        removed = null;
        exposure = null;
        currentKey = null;
        fit();
        syncOperation();
        syncManual();
        showBalconyEditor(false);
        status(plot.boundaryType.startsWith('Estimated')
          ? 'Estimated study outline. Use Edit boundary to enter your property measurements.' : `${plot.boundaryType}.`);
      }
      study = next;
      streetControls();
      if (balconyKey !== nextBalconyKey) {
        deckSolids = volumes;
        balconyRoofs = roofs;
        balconyKey = nextBalconyKey;
        prepared = preparePlot(analysisPlot());
        currentKey = null;
      }
      balconyRoster();
      const key = dateKey(next.date).slice(5);
      for (const preset of presets) preset.setAttribute('aria-pressed', String(preset.dataset.plotDate === key));
      const { sunrise, sunset, polar } = next.daily;
      const events = [sunrise != null ? `Sunrise ${clockText(sunrise)}` : '', sunset != null ? `Sunset ${clockText(sunset)}` : ''].filter(Boolean);
      $('plot-daylight').textContent = events.length ? events.join(' / ') : `Sunlight today: ${polar}`;
      calculate();
      roster();
      summary();
      queuePaint();
    },
    time(minute, solar) {
      lastSolar = solar;
      lastMinute = minute;
      const value = clockText(minute);
      const slider = $('plot-time');
      slider.value = minute;
      slider.setAttribute('aria-valuetext', value);
      slider.style.setProperty('--progress', `${100 * minute / 1435}%`);
      $('plot-time-label').textContent = value;
      if (state.mode === 'sun') updateReading();
      queuePaint();
    },
    playing(playing) {
      $('plot-play').setAttribute('aria-label', playing ? 'Pause property sunlight' : 'Play property sunlight');
      $('plot-play').querySelector('use').setAttribute('href', playing ? '#i-pause' : '#i-play');
    },
  };
}
