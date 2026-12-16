// Runs the alignment off the main thread so the studio stays responsive.
import {alignScore} from './lib/sync.js';

self.onmessage = ({data}) => {
  try {
    const result = alignScore(data, (message, progress) => self.postMessage({type: 'progress', message, progress}));
    self.postMessage({type: 'done', result});
  } catch (error) {
    self.postMessage({type: 'error', message: error.message || String(error)});
  }
};
