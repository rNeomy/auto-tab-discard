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

const icon = {
  disabled(tab, title) {
    chrome.action.setTitle({
      tabId: tab.id,
      title
    }, () => chrome.runtime.lastError);
    chrome.action.setIcon({
      tabId: tab.id,
      path: {
        '16': '/data/icons/disabled/16.png',
        '32': '/data/icons/disabled/32.png'
      }
    });
  },
  reset(tab) {
    chrome.action.setTitle({
      tabId: tab.id,
      title: chrome.runtime.getManifest().name
    }, () => chrome.runtime.lastError);
    chrome.action.setIcon({
      tabId: tab.id,
      path: {
        '16': '/data/icons/16.png',
        '32': '/data/icons/32.png'
      }
    });
  }
};

export {query, notify, log, match, icon};

