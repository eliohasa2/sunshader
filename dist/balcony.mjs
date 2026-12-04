import { balconyFootprint, buildingFacades, directions } from './model.mjs?v=seasons';

const $ = (id) => document.getElementById(id);
const meters = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const direction = (facade) => directions[Math.round(facade.bearing / 45) % directions.length];

export function mountBalconyFields({ chooseBuilding, place, resize }) {
  const buildingInput = $('facade-building');
  const sideInput = $('facade-side');
  const offsetInput = $('facade-offset');
  const fields = { floor: 'floor', width: 'space-width', depth: 'space-depth', cover: 'cover' };
  let record, building;
  function chooseSide() {
    if (!sideInput.value || !building) return;
    place({ facadeId: sideInput.value, offset: Number(offsetInput.value) / 100, buildingId: building.id });
  }
  sideInput.addEventListener('change', chooseSide);
  offsetInput.addEventListener('input', chooseSide);
  buildingInput.addEventListener('change', () => chooseBuilding(buildingInput.value));
  $('facade-remove').addEventListener('click', () => place(null));
  for (const [key, id] of Object.entries(fields)) {
    $(id).addEventListener('change', (event) => {
      const input = event.target;
      const value = input.value;
      if (!input.validity.valid || key !== 'floor' && key !== 'cover' && !value) {
        input.value = record.space[key];
        return;
      }
      resize(key, key === 'cover' ? value === '1' : value === '' ? null : Number(value));
    });
  }
  return {
    update(next, buildings, roofs) {
      record = next;
      const visible = buildings.filter((item) => item.visible !== false);
      building = visible.find(({ id }) => id === record.buildingId);
      buildingInput.replaceChildren(new Option('Choose a visible building', ''), ...visible.map(({ id, label }) => new Option(label, id)));
      buildingInput.value = building?.id ?? '';
      const facades = buildingFacades(building).filter(({ length }) => length >= record.space.width);
      sideInput.replaceChildren(new Option('Choose a side', ''), ...facades.map((facade) =>
        new Option(`${direction(facade)}${facade.courtyard ? ' courtyard' : ''} wall (${meters.format(facade.length)} m)`, facade.id)));
      const footprint = balconyFootprint(building, record.space, record.placement);
      sideInput.value = footprint?.facade.id ?? '';
      sideInput.disabled = !facades.length;
      offsetInput.disabled = !footprint;
      offsetInput.value = footprint ? Math.round(record.placement.offset * 100) : 50;
      for (const [key, id] of Object.entries(fields)) $(id).value = key === 'cover' ? Number(record.space[key]) : record.space[key] ?? '';
      $('facade-remove').hidden = !record.placement;
      $('facade-status').textContent = !visible.length ? 'Add a house or garage to the plan to place a balcony.'
        : !building ? 'Choose a visible building.'
        : !facades.length ? 'Adjust the balcony width to fit a wall.'
        : footprint ? `${direction(footprint.facade)}-facing placement.${record.space.floor == null ? ' Enter a floor to calculate sun and shadows.' : ' Drag the balcony to move it.'}`
        : 'Click a highlighted wall or drag from one wall to another.';
      if (footprint && roofs[building.id]) $('facade-status').textContent += ' The model uses a taller roof to include the entered floor.';
    },
  };
}
