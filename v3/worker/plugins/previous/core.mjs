import {log, query} from '../../core/utils.mjs';

const observe = activeInfo => chrome.tabs.get(activeInfo.tabId, tab => tab.index - 1 >= 0 && query({
  windowId: activeInfo.windowId,
  index: tab.index - 1,
  discarded: true
}).then(tbs => {
  if (tbs.length) {
    log('release discarding of the previous tab', tbs[0]);
    chrome.tabs.reload(tbs[0].id);
  }
}));

let ready = false;
let enabled = false;
const pending = [];

const onActivated = activeInfo => {
  if (!ready) {
    pending.push(activeInfo);
    return;
  }
  if (!enabled) {
    return;
  }
  observe(activeInfo);
};

// Register synchronously so Firefox can wake the non-persistent background page
// for this event; `enable()` runs after the asynchronous preference read.
chrome.tabs.onActivated.addListener(onActivated);

function enable() {
  log('previous.enable is called');
  ready = true;
  enabled = true;

  const queued = pending.splice(0);
  const queuedIds = new Set(queued.map(info => info.tabId));
  for (const info of queued) {
    observe(info);
  }

  query({
    active: true,
    currentWindow: true
  }).then(tbs => {
    if (enabled && tbs.length && queuedIds.has(tbs[0].id) === false) {
      observe({
        tabId: tbs[0].id
      });
    }
  });
}
function disable() {
  log('previous.disable is called');
  ready = true;
  enabled = false;
  pending.length = 0;
}

export default {
  enable,
  disable
};
