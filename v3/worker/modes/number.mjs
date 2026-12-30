import {storage} from '../core/prefs.mjs';
import {log, query, match, icon} from '../core/utils.mjs';
import {discard} from '../core/discard.mjs';
import {starters} from '../core/startup.mjs';
import {interrupts} from '../plugins/loader.mjs';
import {api} from '../core/api.js';

const apiBridge = typeof api === 'undefined' ? null : api;

const number = {
  IGNORE: Object.freeze({ // ignore defaults
    'idle': false,
    'battery': false,
    'online': false,
    'number': 0,
    'period': 0,
    'max.single.discard': Infinity,
    'ignore.meta.data': true
  })
};
const pluginFilters = {}; // this object adds custom filters to the number-based discarding

number.install = period => {
  // checking period is between 1 minute to 20 minutes
  period = Math.min(20 * 60, Math.max(60, period / 3));

  chrome.alarms.create('number.check', {
    when: Date.now() + period * 1000,
    periodInMinutes: period / 60
  });
};
number.remove = () => {
  chrome.alarms.clear('number.check');
};
let checkingPressure = false;
number.pressure = async (id, level) => {
  const ps = await storage({'pressure-source': '', 'tmp_disable': 0, 'period': 600});
  if (!id || id !== ps['pressure-source'] || ps.tmp_disable || !ps.period || checkingPressure) {
    return false;
  }
  checkingPressure = true;
  try {
    // Keep the cooldown across service worker restarts.
    const key = 'pressure-last-check';
    const last = await storage({[key]: 0}, 'session');
    const now = Date.now();
    if (now - last[key] < 60000) {
      return false;
    }
    await chrome.storage.session.set({[key]: now});
    await number.check(undefined, {
      'pressure-limit': level === 'critical' ? 2 : 1,
      'memory-enabled': false,
      'exclude-active': true,
      'form': true,
      'pinned': true,
      'audio': true
    }, 'memory-pressure');
    return true;
  }
  finally {
    checkingPressure = false;
  }
};

// filterTabsFrom is a list of tabs that if provided, discarding only happens on them (undefined checks all tabs, an empty list matches no tab)
// ops is the preference object overwrite
number.check = async (filterTabsFrom, ops = {}, reason) => {
  if (typeof interrupts !== 'undefined') {
    // wait for plug-ins to be ready
    await interrupts['before-action']();
  }
  else {
    console.warn('plugins module is not loaded');
  }

  log('number.check is called', reason);
  const prefs = await storage({
    'mode': 'time-based',
    'pressure-source': '',
    'number': 6,
    'max.single.discard': 50, // max number of tabs to discard
    'period': 10 * 60, // in seconds
    'audio': true, // audio = true => do not discard if audio is playing
    'paused': false, // paused = true => do not discard if there is a paused media player
    'pinned': false, // pinned = true => do not discard if tab is pinned
    'split-view': true, // split-view = true => do not discard split tabs if either tab of the split is focused
    'battery': false, // battery = true => only discard if power is disconnected
    'online': false, // online = true => do not discard if there is no INTERNET connection
    'form': true, // form = true => do not discard if form data is changed
    'whitelist': [],
    'notification.permission': false,
    'whitelist-url': [],
    'memory-enabled': false,
    'memory-value': 60,
    'idle': false,
    'idle-timeout': 5 * 60, // in seconds
    'exclude-active': true,
    'icon-update': false
  });

  Object.assign(prefs, await storage({
    'whitelist.session': []
  }, 'session'));

  Object.assign(prefs, ops);
  if (reason === 'number/1' && prefs['pressure-source']) {
    number.remove();
    return; // an already queued timer
  }
  if (ops['pressure-limit']) {
    prefs['max.single.discard'] = Math.min(prefs['max.single.discard'], ops['pressure-limit']);
  }

  // only check if idle
  if (prefs.idle) {
    const state = await chrome.idle.queryState(prefs['idle-timeout']);
    if (state !== chrome.idle.IdleState.IDLE) {
      return log('discarding is skipped', 'not in the idle state');
    }
  }
  // only check if on battery
  if (prefs.battery && navigator.getBattery) {
    const charging = await navigator.getBattery().then(b => b.charging === true || b.chargingTime !== Infinity);
    if (charging) {
      return log('discarding is skipped', 'Power is plugged-in');
    }
  }
  // only check if INTERNET is connected
  if (prefs.online && navigator.onLine === false) {
    return log('discarding is skipped', 'No INTERNET connection detected');
  }

  let round;
  if (apiBridge && apiBridge.active()) {
    round = await apiBridge.beginRound(reason, ops);
    if (round.allowed === false) {
      return log('discarding is skipped', 'the discard round was not allowed', reason);
    }
  }

  // get the total number of active tabs
  const options = {
    url: '*://*/*',
    discarded: false
    // we need to update the icon for not-discardable tabs. So do not exclude them
    // autoDiscardable: true
  };
  // we may run "number.check" to update the icon of the active tab. The active tab is ignored anyway
  if (prefs['exclude-active']) {
    options.active = false;
  }
  if (prefs.pinned) {
    options.pinned = false;
  }
  if (prefs.audio) {
    options.audible = false;
  }
  let tbs = await query(options);
  if (ops['pressure-limit']) {
    tbs = tbs.filter(t => !t.incognito && t.status === 'complete' && t.autoDiscardable !== false)
      .sort((a, b) => a.lastAccessed - b.lastAccessed);
  }

  // scope first so an empty filter returns early and out-of-scope tabs are not touched
  if (filterTabsFrom) {
    const ids = filterTabsFrom.map(t => t.id);
    tbs = tbs.filter(tb => ids.includes(tb.id));
  }

  // remove tabs based on custom filters
  for (const {prepare, check} of Object.values(pluginFilters)) {
    await prepare();
    tbs = tbs.filter(check);
  }
  // remove tabs that match one of the matching lists
  let exceptionCount = 0;

  if (
    prefs['whitelist'].length ||
    prefs['whitelist.session'].length ||
    (prefs.mode === 'url-based' && prefs['whitelist-url'].length)
  ) {
    tbs = tbs.filter(tb => {
      try {
        const {hostname} = new URL(tb.url);

        const m = list => match(list, hostname, tb.url);
        // if we are on url-based mode, remove tabs that are not on the list (before fetching meta)
        if (prefs.mode === 'url-based' && m(prefs['whitelist-url']) !== true) {
          icon.disabled(tb, 'tab is in the whitelist');
          log('number.check', 'tab is ignored', 'url-based whitelist', tb.url);
          exceptionCount += 1;
          return false;
        }
        // is the tab in whitelist, remove it (before fetching meta)
        if (m(prefs['whitelist']) || m(prefs['whitelist.session'])) {
          icon.disabled(tb, 'tab is in either the session whitelist or permanent whitelist');
          log('number.check', 'tab is ignored', 'whitelist', tb.url);
          exceptionCount += 1;
          return false;
        }
        return true;
      }
      catch (e) {
        return false;
      }
    });
  }
  // do not discard a split tab if either tab of the split is focused
  if (prefs['split-view']) {
    const focused = await query({active: true});
    const ids = new Set(focused.map(t => t.splitViewId).filter(id => id >= 0));
    if (ids.size) {
      tbs = tbs.filter(tb => {
        if (ids.has(tb.splitViewId)) {
          icon.disabled(tb, 'tab is part of a focused split view');
          log('number.check', 'tab is ignored', 'split view is focused', tb.url);
          exceptionCount += 1;
          return false;
        }
        return true;
      });
    }
  }
  // do not discard if number of tabs is smaller than required (if icon-update is false)
  if (prefs['icon-update'] === false) {
    if (tbs.length + exceptionCount <= prefs.number) {
      return log(
        'number.check', 'total number of active tabs', tbs.length,
        ' + ignored tabs', exceptionCount,
        'is equal or smaller than', prefs.number
      );
    }
  }

  const now = Date.now();
  const map = new Map();
  const arr = [];
  // snapshot the number of tabs already excluded (whitelist, split view) before
  // the meta scan; the surplus below is computed from "tbs" (all remaining
  // active tabs), in-loop rejections (not old, audio, form, ...) are still
  // active tabs and hence already included in "tbs"
  // https://github.com/rNeomy/auto-tab-discard/issues/464
  const preExceptions = exceptionCount;
  let memDiscards = 0;
  for (const tb of tbs) {
    try {
      const ms = tb.status === 'unloaded' ? [] : await chrome.scripting.executeScript({
        target: {
          tabId: tb.id,
          allFrames: true
        },
        files: ['/data/inject/meta.js']
      }).then(r => r.map(o => o.result), () => []);

      // remove protected tabs (e.g. addons.mozilla.org)
      if (ms.length === 0) {
        if (ops['ignore.meta.data'] === true && tb.url.startsWith('http') !== true) {
          log('discarding aborted', 'metadata fetch error', tb.url);
          icon.disabled(tb, 'metadata fetch error');
          exceptionCount += 1;
          continue;
        }
      }
      const meta = Object.assign({}, ...ms);
      if (ops['pressure-limit'] && !Number.isFinite(meta.time)) {
        continue;
      }
      log('number check', 'got meta data of tab');
      meta.forms = ms.some(o => o && o.forms);
      meta.audible = ms.some(o => o && o.audible);
      meta.paused = ms.some(o => o && o.paused);

      if (prefs.audio && prefs.period > 0) {
        // Media may stop while the asynchronous metadata scan is in progress.
        const observed = Date.now();
        const stopped = ms.reduce((time, o) => {
          const value = o && o.mediaStop;
          return Number.isFinite(value) && value >= 0 && value <= observed ? Math.max(time, value) : time;
        }, 0);
        if (stopped) {
          meta.time = Math.max(meta.time || 0, stopped);
        }
      }

      // is the tab using too much memory, discard instantly
      if (prefs['memory-enabled'] && meta.memory && meta.memory > prefs['memory-value'] * 1024 * 1024) {
        log('forced discarding', 'memory usage');
        if (apiBridge && apiBridge.active()) {
          await apiBridge.submit(round, [tb], ops, {trigger: 'automatic'});
        }
        else {
          discard(tb);
        }
        memDiscards += 1;
        continue;
      }
      // is this tab loaded
      if (meta.ready !== true && ops['ignore.ready.state'] !== true) {
        log('discarding aborted', 'tab is not ready', tb.id, tb.url);
        exceptionCount += 1;
        continue;
      }
      // is tab playing audio
      if (prefs.audio && meta.audible) {
        log('discarding aborted', 'audio is playing', tb.id, tb.url);
        icon.disabled(tb, 'tab plays an audio');
        exceptionCount += 1;
        continue;
      }
      if (prefs.paused && meta.paused) {
        log('discarding aborted', 'player is paused', tb.id, tb.url);
        icon.disabled(tb, 'tab has a paused player');
        exceptionCount += 1;
        continue;
      }
      // is there an unsaved form
      if (prefs.form && meta.forms) {
        log('discarding aborted', 'active form', tb.id, tb.url);
        icon.disabled(tb, 'there is an active form on this tab');
        exceptionCount += 1;
        continue;
      }
      // is notification allowed
      if (prefs['notification.permission'] && meta.permission) {
        log('discarding aborted', 'tab has notification permission');
        icon.disabled(tb, 'tab has notification permission');
        exceptionCount += 1;
        continue;
      }
      if (tb.autoDiscardable === false) {
        log('discarding aborted', 'tab is not discardable', tb.id, tb.url);
        exceptionCount += 1;
        icon.disabled(tb, 'tab is not discardable');
        continue;
      }
      // check tab's age
      if ((now - meta.time) < prefs.period * 1000) {
        log('discarding aborted', 'tab is not old', tb.id, tb.url);
        exceptionCount += 1;
        // in case the icon is blue because of a condition that met before
        icon.reset(tb);
        continue;
      }
      // in case the tab is not excluded by the initial query
      if (tb.active) {
        log('discarding aborted', 'tab is active', tb.id, tb.url);
        exceptionCount += 1;
        icon.reset(tb);
        continue;
      }
      map.set(tb, meta);
      arr.push(tb);
      if (arr.length > prefs['max.single.discard']) {
        log('number.check', 'breaking', 'max number of tabs reached');
        break;
      }
    }
    catch (e) {
      console.warn(e);
    }
  }
  // do not discard if number of tabs is smaller than required (if icon-update is true)
  if (prefs['icon-update'] === true) {
    if (tbs.length + exceptionCount <= prefs.number) {
      return log(
        'number.check', 'total number of active tabs', tbs.length,
        ' + ignored tabs', exceptionCount,
        'is equal or smaller than', prefs.number
      );
    }
  }

  // ready to discard
  log('number check', 'tabs that are ignored', exceptionCount);
  log('number check', 'possible tabs that could get discarded', arr.length);
  // compute the surplus to discard from the actual number of active tabs, not
  // from the number of collected candidates; the scan loop above stops early,
  // which otherwise silently disables discarding when 'max.single.discard'
  // is smaller than or equal to 'number'
  // https://github.com/rNeomy/auto-tab-discard/issues/464
  const surplus = Math.max(0, tbs.length + preExceptions - memDiscards - prefs.number);
  log('number check', 'surplus', surplus);
  const tbds = arr
    .sort((a, b) => map.get(a).time - map.get(b).time)
    .slice(0, Math.min(surplus, prefs['max.single.discard']));

  log('number check', 'discarding', tbds.length);
  const checked = [];
  for (const tb of tbds) {
    if (ops['pressure-limit']) {
      const current = await chrome.tabs.get(tb.id).catch(() => null);
      if (!current || current.active || current.pinned || current.audible || current.discarded ||
          !current.autoDiscardable || current.status !== 'complete' || current.pendingUrl ||
          current.url !== tb.url || current.lastAccessed !== tb.lastAccessed) {
        continue;
      }
    }
    checked.push(tb);
  }
  if (apiBridge && apiBridge.active()) {
    await apiBridge.submit(round, checked, ops, {trigger: round && round.manual ? 'menu' : 'automatic'});
  }
  else {
    for (const tb of checked) {
      discard(tb);
    }
  }
};

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'number.check') {
    log('alarm fire', 'number.check', alarm.name);

    // make sure alarm is firing next time
    if (alarm.periodInMinutes) {
      chrome.alarms.create(alarm.name, {
        when: Date.now() + alarm.periodInMinutes * 60 * 1000,
        periodInMinutes: alarm.periodInMinutes
      });
    }

    number.check(undefined, undefined, 'number/1');
  }
});
// fix outdated alarms
chrome.idle.onStateChanged.addListener(state => {
  if (state === 'active') {
    const now = Date.now();
    chrome.alarms.getAll(alarms => {
      for (const o of alarms) {
        if (o.scheduledTime < now) {
          chrome.alarms.create(o.name, {
            when: now + Math.round(Math.random() * 10000),
            periodInMinutes: o.periodInMinutes
          });
        }
      }
    });
  }
});

/* start */
{
  const check = () => storage({
    'pressure-source': '',
    'mode': 'time-based',
    'period': 10 * 60, // in seconds
    'tmp_disable': 0
  }).then(ps => {
    if (
      ps.period && !ps['pressure-source'] &&
      (ps.mode === 'time-based' || ps.mode === 'url-based') &&
      ps['tmp_disable'] === 0 &&
      (!apiBridge || apiBridge.automaticPaused() === false)
    ) {
      number.install(ps.period);
    }
    else {
      number.remove();
    }
  });
  number.refresh = check;
  starters.push(check);
  chrome.storage.onChanged.addListener(ps => {
    if (ps.period || ps.mode || ps['tmp_disable'] || ps['pressure-source']) {
      check();
    }
  });
}

/* inject to existing tabs */
starters.push(() => chrome.app && query({
  url: '*://*/*',
  discarded: false
}).then(tbs => {
  const contentScripts = chrome.app.getDetails().content_scripts;
  for (const tab of tbs) {
    for (const cs of contentScripts) {
      chrome.scripting.executeScript({
        target: {
          tabId: tab.id,
          allFrames: cs.all_frames
        },
        files: cs.js
      }).catch(() => {});
    }
  }
}));

/* temporarily disable auto discarding; -1 pauses until the user turns it back on */
{
  const exit = () => {
    chrome.action.setIcon({
      path: {
        '16': '/data/icons/tmp/' + '/16.png',
        '32': '/data/icons/tmp/' + '/32.png'
      }
    });
    chrome.action.setTitle({
      title: chrome.i18n.getMessage('bg_msg_2')
    });
  };
  const restore = () => {
    chrome.action.setIcon({
      path: {
        '16': '/data/icons/16.png',
        '32': '/data/icons/32.png'
      }
    });
    chrome.action.setTitle({
      title: chrome.runtime.getManifest().name
    });
  };
  chrome.storage.onChanged.addListener(ps => {
    if (ps['tmp_disable']) {
      const value = ps['tmp_disable'].newValue;
      if (value > 0) { // timed disabling
        chrome.alarms.create('tmp.disable', {
          when: Date.now() + value * 60 * 60 * 1000
          // when: Date.now() + 120 * 1000
        });
        exit();
      }
      else if (value === -1) { // paused until the user turns discarding back on
        // clear a pending timed resume, the pause is indefinite now
        chrome.alarms.clear('tmp.disable');
        exit();
      }
      else {
        chrome.alarms.clear('tmp.disable');
        restore();
      }
    }
  });
  starters.push(() => storage({
    'tmp_disable': 0
  }).then(ps => {
    if (ps['tmp_disable'] === -1) { // no timer is expected; stay paused
      exit();
    }
    else if (ps['tmp_disable']) {
      // verify timer is installed
      chrome.alarms.get('tmp.disable', a => {
        if (a) {
          exit();
        }
        else {
          console.info('tmp timer is not present. Re-enabling the numbered module');
          chrome.storage.local.set({
            'tmp_disable': 0
          });
        }
      });
    }
  }));

  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === 'tmp.disable') {
      chrome.storage.local.set({
        'tmp_disable': 0
      });
    }
  });

  /* keyboard command to pause/unpause auto discarding */
  chrome.commands.onCommand.addListener(command => {
    if (command === 'toggle-discarding') {
      storage({'tmp_disable': 0}).then(ps => chrome.storage.local.set({
        'tmp_disable': ps['tmp_disable'] ? 0 : -1
      }));
    }
  });
}

export {pluginFilters, number};
