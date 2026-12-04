const portraits = new Set(['lavender', 'rosemary', 'basil', 'mint', 'sage', 'fern', 'chives', 'parsley', 'hosta']);

export function plantCutout(id) {
  return `./assets/plant-cutouts/${id === 'parsley' ? 'mint' : id}.webp`;
}

export function plantPortrait(id) {
  return portraits.has(id) ? `./assets/${id}.webp` : plantCutout(id);
}

export function hasPlantPortrait(id) {
  return portraits.has(id);
}

export function plantImage(id) {
  const image = document.createElement('img');
  image.src = plantCutout(id);
  image.alt = '';
  image.draggable = false;
  return image;
}

export function bindPlantDrag(control, plant, { choose, highlight, drop }) {
  let held, suppressClick = false;
  control.addEventListener('click', (event) => {
    event.stopPropagation();
    if (suppressClick) return;
    choose?.();
  });
  control.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || held) return;
    held = { id: event.pointerId, x: event.clientX, y: event.clientY };
    control.setPointerCapture(event.pointerId);
  });
  control.addEventListener('pointermove', (event) => {
    if (held?.id !== event.pointerId) return;
    if (!held.preview && Math.hypot(event.clientX - held.x, event.clientY - held.y) < 5) return;
    if (!held.preview) {
      held.preview = plantImage(plant);
      held.preview.className = 'balcony-drag-preview';
      document.body.append(held.preview);
    }
    held.preview.style.transform = `translate(${event.clientX - 28}px, ${event.clientY - 28}px)`;
    highlight?.(event);
  });
  const finish = (event) => {
    if (held?.id !== event.pointerId) return;
    const dragged = Boolean(held.preview);
    held.preview?.remove();
    held = null;
    highlight?.(null);
    if (!dragged) return;
    suppressClick = true;
    window.setTimeout(() => { suppressClick = false; }, 50);
    if (event.type === 'pointerup') drop?.(event);
  };
  control.addEventListener('pointerup', finish);
  control.addEventListener('pointercancel', finish);
}
