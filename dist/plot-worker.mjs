import { calculateExposure } from './plot-model.mjs?v=boundary';

self.onmessage = ({ data: { id, plot, date, site } }) => {
  try {
    self.postMessage({ id, result: calculateExposure(plot, new Date(date), site) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
