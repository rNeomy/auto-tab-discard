import {prefs, storage} from './prefs.mjs';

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

// the browser suspends the background script when it is idle, and "prefs" is back to the
// default values when it wakes up without any startup event. Read the stored values on each run
const load = storage(prefs).then(ps => Object.assign(prefs, ps));

{
  const once = () => load.then(() => {
    starters.ready = true;
    starters.cache.forEach(c => c());
    starters.cache.length = 0;
  });

  chrome.runtime.onStartup.addListener(once);
  chrome.runtime.onInstalled.addListener(once);
}

export {starters, load};
