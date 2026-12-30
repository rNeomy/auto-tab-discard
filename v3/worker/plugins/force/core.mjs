import {log, query, match} from '../../core/utils.mjs';
import {storage} from '../../core/prefs.mjs';
import {discard} from '../../core/discard.mjs';

let ready = false;
let enabled = false;
let pending = false;
let running = false;

const hostnameOf = tab => {
  try {
    return new URL(tab.url).hostname;
  }
  catch (e) {
    return '';
  }
};

const protectedTab = (tab, hostname, prefs, session) => {
  if (tab.active || tab.autoDiscardable === false) {
    return true;
  }
  return hostname && (match(prefs['whitelist'], hostname, tab.url) ||
    match(session['whitelist.session'], hostname, tab.url));
};

const nextExtraTab = (tabs, prefs, session, attempted) => {
  const retained = new Set();
  const candidates = [];
  for (const tab of tabs) {
    const hostname = hostnameOf(tab);
    if (!hostname || attempted.has(tab.id)) {
      continue;
    }
    if (protectedTab(tab, hostname, prefs, session)) {
      retained.add(hostname);
    }
    else {
      candidates.push({tab, hostname});
    }
  }
  // An active or exempt tab fills the slot; otherwise retain the most recent.
  candidates.sort((a, b) => (b.tab.lastAccessed || 0) - (a.tab.lastAccessed || 0));
  for (const {tab, hostname} of candidates) {
    if (retained.has(hostname)) {
      return tab;
    }
    retained.add(hostname);
  }
};

const observe = async () => {
  const attempted = new Set();
  while (enabled) {
    const [prefs, session] = await Promise.all([
      storage({'force.hostnames': [], 'force.keep-one': false, 'whitelist': []}),
      storage({'whitelist.session': []}, 'session')
    ]);
    const keepOne = prefs['force.keep-one'];
    if (!prefs['force.hostnames'].length || (!keepOne && attempted.size)) {
      return;
    }
    const tabs = await query({
      ...(keepOne ? {} : {active: false}),
      discarded: false,
      url: prefs['force.hostnames'].map(h => `*://${h}/*`)
    });
    if (!enabled) {
      return;
    }
    if (!keepOne) {
      tabs.filter(tab => !protectedTab(tab, hostnameOf(tab), prefs, session)).forEach(discard);
      return;
    }
    const extra = nextExtraTab(tabs, prefs, session, attempted);
    if (!extra) {
      return;
    }
    attempted.add(extra.id);
    // Do not queue title/favicon updates against this snapshot. Discard now,
    // then re-read the tabs in case the tab we kept has been closed or moved.
    try {
      await chrome.tabs.discard(extra.id);
    }
    catch (e) {
      log('force', 'could not discard tab', extra.id, e);
    }
  }
};

const sweep = async () => {
  if (running) {
    return;
  }
  running = true;
  while (enabled && pending) {
    pending = false;
    try {
      await observe();
    }
    catch (e) {
      log('force', e);
    }
  }
  running = false;
};

// Register synchronously so Firefox can wake the non-persistent background page.
chrome.tabs.onActivated.addListener(() => {
  if (!ready || enabled) {
    pending = true;
    sweep();
  }
});

function enable() {
  log('force.enable is called');
  ready = true;
  enabled = true;
  sweep();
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
