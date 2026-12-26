import {load} from './prefs.mjs';

const starters = {
  ready: false,
  cache: [],
  push(c) {
    if (starters.ready) {
      return c();
    }
    starters.cache.push(c);
  }
};

{
  const once = () => load.then(() => {
    starters.ready = true;
    starters.cache.forEach(c => c());
    starters.cache.length = 0;
  });

  chrome.runtime.onStartup.addListener(once);
  chrome.runtime.onInstalled.addListener(once);
}

export {starters};
