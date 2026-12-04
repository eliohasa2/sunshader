import { clamp, lightClass, plantCatalog, receivesSun } from './model.mjs?v=garden-release';
import { bindPlantDrag, plantImage } from './plant-visual.mjs?v=garden-release';

const $ = (id) => document.getElementById(id);
const meters = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });

function sunDuration(minutes) {
  const m = Math.round(minutes);
  const h = Math.floor(m / 60);
  return [h ? `${h} h` : '', m % 60 ? `${m % 60} min` : ''].filter(Boolean).join(' ') || '0 min';
}

export function fitsPot(point, pot, space, placements, excludedId) {
  if (pot > space.width || pot > space.depth) return false;
  return !placements.some((item) => item.key !== excludedId && Math.hypot((item.x - point.x) * space.width,
    (item.y - point.y) * space.depth) < (pot + plantCatalog[item.plant].pot) / 2);
}

export function mountBalcony({ onChange }) {
  const board = $('balcony-bed');
  const controls = $('balcony-pots');
  const palette = $('balcony-palette');
  const cursorDisplay = $('balcony-cursor');
  let study, picks = [], placements = [], selected = null, armed = null, cursor = { x: .5, y: .5 };
  const status = (text) => { $('balcony-placement-status').textContent = text; };

  function light(point) {
    const xy = study.geometry.point(point.x, point.y);
    const height = study.geometry.height + .35;
    return study.daily.path.reduce((sum, sun) => sum + (receivesSun(xy, height, sun, study.site.buildings, study.geometry, study.space) ? 5 : 0), 0);
  }
  function updateSelection() {
    $('balcony-remove').hidden = !selected;
    for (const control of controls.children) control.setAttribute('aria-pressed', String(control.dataset.key === selected));
    for (const control of palette.children) control.setAttribute('aria-pressed', String(control.dataset.plant === armed));
    board.classList.toggle('has-selection', Boolean(armed || selected));
  }
  function select(key) {
    selected = key;
    armed = null;
    const item = placements.find((entry) => entry.key === key);
    if (item) status(`${plantCatalog[item.plant].name} gets ${sunDuration(light(item))} of direct sun at this spot.`);
    updateSelection();
  }
  function choose(id, focus = false) {
    selected = null;
    armed = id;
    status(`${plantCatalog[id].name} selected. Click the balcony to place it.`);
    updateSelection();
    if (focus) board.focus({ preventScroll: true });
  }
  function sync() {
    renderPots();
    onChange(placements.slice());
  }
  function drop(plant, newPoint, key = null) {
    const pot = plantCatalog[plant].pot;
    const { width, depth } = study.space;
    const xEdge = Math.min(.5, pot / width / 2), yEdge = Math.min(.5, pot / depth / 2);
    const position = { x: clamp(newPoint.x, xEdge, 1 - xEdge), y: clamp(newPoint.y, yEdge, 1 - yEdge) };
    if (!fitsPot(position, pot, study.space, placements, key)) {
      status(`${plantCatalog[plant].name} needs a clear spot with room for its pot.`);
      return;
    }
    const current = placements.find((item) => item.key === key);
    if (current) Object.assign(current, position);
    else if (placements.length >= 32) {
      status('Remove a plant to make room for a new one.');
      return;
    } else {
      key = crypto.randomUUID();
      placements.push({ key, plant, ...position });
    }
    sync();
    select(key);
  }
  function remove() {
    const item = placements.find(({ key }) => key === selected);
    if (!item) return;
    placements = placements.filter(({ key }) => key !== selected);
    selected = null;
    status(`Removed ${plantCatalog[item.plant].name}.`);
    sync();
    board.focus({ preventScroll: true });
  }
  function pointerPosition(event) {
    const rect = board.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  }
  function inside({ x, y }) { return x >= 0 && x <= 1 && y >= 0 && y <= 1; }
  function drag(control, plant, key) {
    bindPlantDrag(control, plant, {
      choose: () => key ? select(key) : choose(plant),
      highlight: (event) => board.classList.toggle('drop-target', Boolean(event && inside(pointerPosition(event)))),
      drop: (event) => {
        const point = pointerPosition(event);
        if (inside(point)) drop(plant, point, key);
      },
    });
  }
  function renderPots() {
    controls.replaceChildren(...placements.map((item) => {
      const plant = plantCatalog[item.plant];
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'balcony-pot';
      control.dataset.key = item.key;
      control.setAttribute('aria-label', `${plant.name} on the balcony`);
      control.title = `${plant.name} · ${sunDuration(light(item))} direct sun`;
      control.style.left = `${item.x * 100}%`;
      control.style.top = `${item.y * 100}%`;
      control.style.setProperty('--pot-width', `${Math.min(90, 155 * plant.pot / study.space.width)}%`);
      control.append(plantImage(item.plant));
      drag(control, item.plant, item.key);
      return control;
    }));
    updateSelection();
  }
  function renderPalette() {
    palette.replaceChildren(...picks.slice(0, 6).map((plant) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'balcony-plant';
      control.dataset.plant = plant.id;
      control.append(plantImage(plant.id), document.createTextNode(plant.name));
      drag(control, plant.id, null);
      return control;
    }));
    $('balcony-rack-context').textContent = picks.length ? 'Best suited to the selected date and available light.'
      : 'No outdoor matches for the selected date and modeled light.';
    updateSelection();
  }
  function placeAt(point) {
    if (armed) drop(armed, point);
    else if (selected) {
      const item = placements.find(({ key }) => key === selected);
      if (item) drop(item.plant, point, selected);
    } else status(`This spot gets ${sunDuration(light(point))} of direct sun.`);
  }
  board.addEventListener('click', (event) => placeAt(pointerPosition(event)));
  board.addEventListener('keydown', (event) => {
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); return; }
    if (event.target !== board) return;
    if (event.key === 'Escape') { armed = selected = null; updateSelection(); return; }
    const delta = { ArrowRight: [.06, 0], ArrowLeft: [-.06, 0], ArrowUp: [0, -.06], ArrowDown: [0, .06] }[event.key];
    if (delta) {
      event.preventDefault();
      cursor = { x: clamp(cursor.x + delta[0], .04, .96), y: clamp(cursor.y + delta[1], .04, .96) };
      cursorDisplay.hidden = false;
      cursorDisplay.style.left = `${cursor.x * 100}%`;
      cursorDisplay.style.top = `${cursor.y * 100}%`;
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      placeAt(cursor);
    }
  });
  board.addEventListener('blur', () => { cursorDisplay.hidden = true; });
  $('balcony-remove').addEventListener('click', remove);
  return {
    update(next) {
      const reset = study?.site !== next.site;
      study = next;
      picks = study.plants.filter(({ suitable }) => suitable);
      if (reset) {
        placements = [];
        selected = armed = null;
        status('');
        onChange([]);
      }
      const { width, depth } = study.space;
      board.style.setProperty('--deck-ratio', clamp(width / depth, .7, 4));
      board.style.setProperty('--deck-width', `${Math.min(100, 92 * width / depth / 2)}%`);
      $('balcony-size').textContent = `${meters.format(width)} × ${meters.format(depth)} m`;
      $('balcony-light').replaceChildren(...study.daily.totals.slice(1).map((minutes) => {
        const cell = document.createElement('span');
        cell.dataset.light = lightClass(minutes / 60);
        return cell;
      }));
      renderPalette();
      renderPots();
    },
    choose(id) {
      choose(id);
      $('balcony-arrangement').scrollIntoView({ block: 'center', behavior: 'instant' });
      board.focus({ preventScroll: true });
    },
  };
}
