import {log, query} from '../../core/utils.mjs';
import {pluginFilters} from '../../modes/number.mjs';

let ready = false;
let enabled = false;
const pending = new Set();

const observe = windowId => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    query({
      discarded: true,
      windowId
    }).then(tabs => tabs.forEach(tab => chrome.tabs.reload(tab.id)));
  }
};

const onFocusChanged = windowId => {
  if (!ready) {
    if (windowId !== chrome.windows.WINDOW_ID_NONE) {
      pending.add(windowId);
    }
    return;
  }
  if (!enabled || windowId === chrome.windows.WINDOW_ID_NONE) {
    return;
  }
  observe(windowId);
};

// Register synchronously so Firefox can wake the non-persistent background page
// for this event; `enable()` runs after the asynchronous preference read.
chrome.windows.onFocusChanged.addListener(onFocusChanged);

function enable() {
  log('installing focus/core.js');
  ready = true;
  enabled = true;

  const windows = new Set(pending);
  pending.clear();
  query({
    currentWindow: true,
    active: true
  }).then(tbs => {
    if (tbs.length) {
      windows.add(tbs[0].windowId);
    }
    if (enabled) {
      windows.forEach(observe);
    }
  });

  let id;
  pluginFilters['./plugins/focus/core.js'] = {
    prepare() {
      return query({
        active: true,
        currentWindow: true
      }).then(tbs => {
        id = tbs && tbs.length ? tbs[0].windowId : -1;
      });
    },
    check(tab) {
      return tab.windowId !== id;
    }
  };
}
function disable() {
  log('removing focus/core.js');
  ready = true;
  enabled = false;
  pending.clear();
  delete pluginFilters['./plugins/focus/core.js'];
}

export default {
  enable,
  disable
};
