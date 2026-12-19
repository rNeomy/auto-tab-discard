import {log, query, match} from '../../core/utils.mjs';
import {storage} from '../../core/prefs.mjs';
import {discard} from '../../core/discard.mjs';

const observe = () => {
  Promise.all([
    storage({
      'force.hostnames': [],
      'whitelist': []
    }),
    storage({
      'whitelist.session': []
    }, 'session')
  ]).then(([prefs, session]) => {
    if (prefs['force.hostnames'].length) {
      query({
        active: false,
        discarded: false,
        url: prefs['force.hostnames'].map(h => `*://${h}/*`)
      }).then(tbs => tbs.filter(tb => {
        // respect the per-tab exemption ("Keep Selected Tabs for This Session")
        if (tb.autoDiscardable === false) {
          log('force', 'tab is not discardable', tb.id, tb.url);
          return false;
        }
        // respect the permanent and session whitelists
        try {
          const {hostname} = new URL(tb.url);

          if (match(prefs['whitelist'], hostname, tb.url) ||
            match(session['whitelist.session'], hostname, tb.url)) {
            log('force', 'tab is ignored', 'whitelist', tb.url);
            return false;
          }
        }
        catch (e) {
          // url is not parseable; treat as a non-whitelisted tab
        }
        return true;
      }).forEach(discard));
    }
    else {
      log('Please disable forced plug-in', 'there is not hostname in the list');
    }
  });
};

let ready = false;
let enabled = false;
let pending = false;

const onActivated = () => {
  if (!ready) {
    pending = true;
    return;
  }
  if (!enabled) {
    return;
  }
  observe();
};

// Register synchronously so Firefox can wake the non-persistent background page
// for this event; `enable()` runs after the asynchronous preference read.
chrome.tabs.onActivated.addListener(onActivated);

function enable() {
  log('force.enable is called');
  ready = true;
  enabled = true;
  if (pending) {
    pending = false;
    observe();
  }
}
function disable() {
  log('force.disable is called');
  ready = true;
  enabled = false;
  pending = false;
}

export default {
  enable,
  disable
};
