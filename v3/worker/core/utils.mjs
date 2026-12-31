import {prefs, load} from './prefs.mjs';

// buffer log calls until the stored options are loaded so that the event
// that wakes the background script is logged as well
let logReady = false;
let pendingLogs = [];
const writeLog = (time, args) => prefs.log && console.log(time, ...args);
load.then(() => {
  logReady = true;
  for (const [time, args] of pendingLogs) {
    writeLog(time, args);
  }
  pendingLogs = [];
});
const log = (...args) => {
  const time = (new Date()).toLocaleTimeString();
  if (logReady) {
    writeLog(time, args);
  }
  else {
    pendingLogs.push([time, args]);
  }
};

const notify = e => chrome.notifications.create({
  title: chrome.runtime.getManifest().name,
  type: 'basic',
  iconUrl: '/data/icons/48.png',
  message: e.message || e
});

const query = options => chrome.tabs.query(options);

/**
 * Match a hostname against a rule list; a hostname entry matches when it is
 * the hostname itself or one of its subdomains (e.g. example.com also covers
 * www.example.com). Sibling subdomains do not match each other; entries that
 * are supposed to cover a whole site are stored as their registrable domain
 * when they get added from the popup or the context menu (see menu.mjs).
 * "re:"-prefixed entries are regular expressions that test the full URL
 * @param {string[]} list list of rules, as hostnames or regular expressions (prefixed with "re:")
 * @param {string} hostname hostname of the tab to check, normalized from `new URL(tab.url).hostname`
 * @param {string} href full URL of the tab to check
 * @returns {boolean} `true` if the hostname matches any of the rules in the list, `false` otherwise
 */
const match = (list, hostname, href) => {
  const h = (hostname || '').toLowerCase();
  return list.some(rule => {
    if (String(rule).startsWith('re:')) {
      try {
        return new RegExp(String(rule).slice(3)).test(href);
      }
      catch (e) {
        return false;
      }
    }
    const r = String(rule || '').trim().toLowerCase().replace(/^\*\./, '');
    return h === r || h.endsWith('.' + r);
  });
};

/* turn a URL into a regular expression rule matching exactly that URL */
const regexRule = url => 're:^' + url.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '$';

let statusResolver = null;
let statusClearer = null;
const iconStates = new Map();

const renderIcon = tabId => {
  const state = iconStates.get(tabId) || {
    title: chrome.runtime.getManifest().name,
    disabled: false
  };
  let title = state.title;
  let disabled = state.disabled;
  if (statusResolver) {
    const status = statusResolver(tabId);
    if (status) {
      title = status.title;
      if (status.disabled !== undefined) {
        disabled = status.disabled;
      }
    }
  }
  chrome.action.setTitle({
    tabId,
    title
  }, () => chrome.runtime.lastError);
  chrome.action.setIcon({
    tabId,
    path: disabled ? {
      '16': '/data/icons/disabled/16.png',
      '32': '/data/icons/disabled/32.png'
    } : {
      '16': '/data/icons/16.png',
      '32': '/data/icons/32.png'
    }
  });
};

const icon = {
  disabled(tab, title) {
    if (iconStates.size > 500 && !iconStates.has(tab.id)) {
      iconStates.delete(iconStates.keys().next().value);
    }
    iconStates.set(tab.id, {title, disabled: true});
    if (statusClearer) {
      statusClearer(tab.id);
    }
    renderIcon(tab.id);
  },
  reset(tab) {
    iconStates.set(tab.id, {
      title: chrome.runtime.getManifest().name,
      disabled: false
    });
    if (statusClearer) {
      statusClearer(tab.id);
    }
    renderIcon(tab.id);
  },
  refresh(tabId) {
    if (!iconStates.has(tabId)) {
      iconStates.set(tabId, {
        title: chrome.runtime.getManifest().name,
        disabled: false
      });
    }
    renderIcon(tabId);
  },
  setStatusResolver(resolver, clearer) {
    statusResolver = resolver;
    statusClearer = clearer || null;
  }
};

export {query, notify, log, match, icon, regexRule};

