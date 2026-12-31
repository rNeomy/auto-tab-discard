'use strict';

const isFirefox = /Firefox/.test(navigator.userAgent);
const isEdge = /Edg\//.test(navigator.userAgent);

// localization
[...document.querySelectorAll('[data-i18n]')].forEach(e => {
  if (e.dataset.i18nHtml === 'true') {
    // support html content in i18n messages
    e.innerHTML = chrome.i18n.getMessage(e.dataset.i18n);
  }
  else {
    e[e.dataset.i18nValue || 'textContent'] = chrome.i18n.getMessage(e.dataset.i18n);
  }
});

// hover tooltips; only for browsers without interest invoker support
// (Chrome 142+ handles hover/focus/long-press natively via the interestfor attribute)
if (!Object.hasOwn(HTMLButtonElement.prototype, 'interestForElement')) {
  const SHOW_DELAY = 300;
  const HIDE_DELAY = 150;
  [...document.querySelectorAll('.tooltip-wrap')].forEach(wrap => {
    const btn = wrap.querySelector('.tooltip-button');
    const tip = wrap.querySelector('.tooltip-content');
    let timer;
    const show = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!tip.matches(':popover-open')) tip.showPopover({source: btn});
      }, SHOW_DELAY);
    };
    const hide = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (tip.matches(':popover-open')) tip.hidePopover();
      }, HIDE_DELAY);
    };
    btn.addEventListener('mouseenter', show);
    btn.addEventListener('mouseleave', hide);
    btn.addEventListener('focusin', show);
    btn.addEventListener('focusout', hide);
    // entering the open tooltip cancels the pending hide
    tip.addEventListener('mouseenter', () => clearTimeout(timer));
  });
}

// memory
if (!window.performance || !window.performance.memory) {
  document.getElementById('memory').style = `
    pointer-events: none;
    opacity: 0.4;
  `;
}
// battery
if (!navigator.getBattery) {
  document.getElementById('battery').style = `
    pointer-events: none;
    opacity: 0.4;
  `;
}

const info = document.getElementById('info');

const storage = prefs => new Promise(resolve => {
  chrome.storage.managed.get(prefs, ps => {
    chrome.storage.local.get(chrome.runtime.lastError ? prefs : ps || prefs, resolve);
  });
});
const restore = () => storage({
  'period': 10 * 60, // in seconds
  'number': 6, // number of tabs before triggering discard
  'max.single.discard': 50, // max number of tabs to discard
  'trash.period': 24, // in hours
  'trash.unloaded': false,
  'trash.whitelist-url': [],
  'audio': true, // audio = true => do not discard if audio is playing
  'paused': false, // paused = true => do not discard if there is a paused media player
  'pinned': false, // pinned = true => do not discard if tab is pinned
  'split-view': true, // split-view = true => do not discard split tabs if either tab of the split is focused
  'form': true, // form = true => do not discard if form data is changed
  'battery': false, // battery = true => only discard if power is disconnected
  'online': false, // online = true => do not discard if there is no INTERNET connection
  'notification.permission': false, // true => do not discard
  'page.context': false,
  'tab.context': true,
  'link.context': true,
  'log': false,
  'external-discard': 'reject-all',
  'external-allow': [],
  'whitelist': [],
  'whitelist-url': [],
  'mode': 'time-based',
  'click': 'click.popup',
  'faqs': true,
  'favicon': false,
  'prepends': '💤',
  'discard-protected-on-close': false,
  'go-hidden': false,
  'memory-enabled': false,
  'memory-value': 60,
  'simultaneous-jobs': 10,
  'idle': false,
  'idle-timeout': 5 * 60,
  'startup-unpinned': false,
  'startup-pinned': false,
  'startup-release-pinned': false,
  'force.hostnames': [],
  /* plugins */
  './plugins/dummy/core.js': false,
  './plugins/blank/core.js': true,
  './plugins/focus/core.js': false,
  './plugins/trash/core.js': false,
  './plugins/force/core.js': false,
  './plugins/next/core.js': false,
  './plugins/previous/core.js': false,
  './plugins/new/core.js': false,
  './plugins/unloaded/core.js': false,
  './plugins/youtube/core.js': false,
  './plugins/group-collapse/core.js': false,
  'group-collapse.period': 10, // in minutes
  'group-collapse.exceptions': 'whitelist',
  /* menu visibility */
  'menu.discard-tab': true,
  'menu.discard-tree': true,
  'menu.discard-window': false,
  'menu.discard-rights': false,
  'menu.discard-lefts': false,
  'menu.discard-other-windows': true,
  'menu.discard-tabs': true,
  'menu.auto-discardable': true,
  'menu.allow-discardable': true,
  'menu.whitelist-domain': true,
  'menu.release-tab': false,
  'menu.release-tree': false,
  'menu.release-window': false,
  'menu.release-rights': false,
  'menu.release-lefts': false,
  'menu.release-other-windows': false,
  'menu.release-tabs': true,
  'menu.close-tab': false,
  'menu.close-tree': false,
  'menu.close-window': false,
  'menu.close-rights': false,
  'menu.close-lefts': false,
  'menu.close-other-windows': false,
  'menu.close-tabs': false,
  /* popup visibility */
  'popup.discard-tab': true,
  'popup.discard-tree': true,
  'popup.discard-window': true,
  'popup.discard-rights': true,
  'popup.discard-lefts': true,
  'popup.discard-other-windows': true,
  'popup.discard-tabs': true
}).then(prefs => {
  // the plug-in pref might outlive a revoked permission grant; keep the UI truthful
  chrome.permissions.contains({permissions: ['tabGroups']}).then(granted => {
    if (granted === false) {
      document.getElementById('./plugins/group-collapse/core.js').checked = false;
    }
  });
  if (navigator.getBattery === undefined) {
    document.getElementById('battery_enabled').closest('tr').disabled = true;
  }
  document.getElementById('idle').checked = prefs.idle;
  document.getElementById('idle-timeout').value = parseInt(prefs['idle-timeout'] / 60);
  document.getElementById('faqs').checked = prefs.faqs;
  document.getElementById('favicon').checked = prefs.favicon;
  document.getElementById('prepends').value = prefs.prepends;
  document.getElementById('discard-protected-on-close').checked = prefs['discard-protected-on-close'];
  document.getElementById('go-hidden').checked = prefs['go-hidden'];
  if (prefs.period === 0) {
    document.getElementById('period').value = 0;
  }
  else {
    document.getElementById('period').value = Math.max(1, parseInt(prefs.period / 60));
  }
  document.getElementById('trash.period').value = prefs['trash.period'];
  document.getElementById('trash.whitelist-url').value = prefs['trash.whitelist-url'].join(', ');
  document.getElementById('trash.unloaded').checked = prefs['trash.unloaded'];
  document.getElementById('number').value = prefs.number;
  document.getElementById('max.single.discard').value = prefs['max.single.discard'];
  document.getElementById('simultaneous-jobs').value = prefs['simultaneous-jobs'];
  document.getElementById('audio').checked = prefs.audio;
  document.getElementById('paused').checked = prefs.paused;
  document.getElementById('pinned').checked = prefs.pinned;
  document.getElementById('split-view').checked = prefs['split-view'];
  document.getElementById('form').checked = prefs.form;
  document.getElementById('battery_enabled').checked = prefs.battery;
  document.getElementById('online').checked = prefs.online;
  document.getElementById('notification.permission').checked = prefs['notification.permission'];
  document.getElementById('page.context').checked = prefs['page.context'];
  document.getElementById('tab.context').checked = prefs['tab.context'];
  document.getElementById('link.context').checked = prefs['link.context'];
  document.getElementById('log').checked = prefs.log;
  const externalDiscard = document.getElementById('external-discard');
  externalDiscard.value = prefs['external-discard'];
  if (!externalDiscard.value) {
    externalDiscard.value = 'reject-all';
  }
  const externalAllow = prefs['external-allow'];
  document.getElementById('external-allow').value = Array.isArray(externalAllow) ? externalAllow.join(', ') : '';
  document.getElementById('whitelist').value = prefs.whitelist.join(', ');
  document.getElementById('whitelist-url').value = prefs['whitelist-url'].join(', ');
  document.getElementById('force.hostnames').value = prefs['force.hostnames'].join(', ');
  document.getElementById('memory-enabled').checked = prefs['memory-enabled'];
  document.getElementById('memory-value').value = prefs['memory-value'];
  document.getElementById('startup-unpinned').checked = prefs['startup-unpinned'];
  document.getElementById('startup-pinned').checked = prefs['startup-pinned'];
  document.getElementById('startup-release-pinned').checked = prefs['startup-release-pinned'];
  if (prefs.mode === 'url-based') {
    document.getElementById('url-based').checked = true;
  }
  document.getElementById('click').value = prefs.click;
  document.getElementById('./plugins/dummy/core.js').checked = prefs['./plugins/dummy/core.js'];
  document.getElementById('./plugins/blank/core.js').checked = prefs['./plugins/blank/core.js'];
  document.getElementById('./plugins/focus/core.js').checked = prefs['./plugins/focus/core.js'];
  document.getElementById('./plugins/trash/core.js').checked = prefs['./plugins/trash/core.js'];
  document.getElementById('./plugins/force/core.js').checked = prefs['./plugins/force/core.js'];
  document.getElementById('./plugins/next/core.js').checked = prefs['./plugins/next/core.js'];
  document.getElementById('./plugins/previous/core.js').checked = prefs['./plugins/previous/core.js'];
  document.getElementById('./plugins/new/core.js').checked = prefs['./plugins/new/core.js'];
  document.getElementById('./plugins/unloaded/core.js').checked = prefs['./plugins/unloaded/core.js'];
  document.getElementById('./plugins/youtube/core.js').checked = prefs['./plugins/youtube/core.js'];
  document.getElementById('./plugins/group-collapse/core.js').checked = prefs['./plugins/group-collapse/core.js'];
  document.getElementById('group-collapse.period').value = prefs['group-collapse.period'];
  document.getElementById('group-collapse.exceptions').value = prefs['group-collapse.exceptions'];
  /* menu visibility */
  document.getElementById('menu.discard-tab').checked = prefs['menu.discard-tab'];
  document.getElementById('menu.discard-tree').checked = prefs['menu.discard-tree'];
  document.getElementById('menu.discard-window').checked = prefs['menu.discard-window'];
  document.getElementById('menu.discard-rights').checked = prefs['menu.discard-rights'];
  document.getElementById('menu.discard-lefts').checked = prefs['menu.discard-lefts'];
  document.getElementById('menu.discard-other-windows').checked = prefs['menu.discard-other-windows'];
  document.getElementById('menu.discard-tabs').checked = prefs['menu.discard-tabs'];
  document.getElementById('menu.auto-discardable').checked = prefs['menu.auto-discardable'];
  document.getElementById('menu.allow-discardable').checked = prefs['menu.allow-discardable'];
  document.getElementById('menu.whitelist-domain').checked = prefs['menu.whitelist-domain'];
  document.getElementById('menu.release-tab').checked = prefs['menu.release-tab'];
  document.getElementById('menu.release-tree').checked = prefs['menu.release-tree'];
  document.getElementById('menu.release-window').checked = prefs['menu.release-window'];
  document.getElementById('menu.release-rights').checked = prefs['menu.release-rights'];
  document.getElementById('menu.release-lefts').checked = prefs['menu.release-lefts'];
  document.getElementById('menu.release-other-windows').checked = prefs['menu.release-other-windows'];
  document.getElementById('menu.release-tabs').checked = prefs['menu.release-tabs'];
  document.getElementById('menu.close-tab').checked = prefs['menu.close-tab'];
  document.getElementById('menu.close-tree').checked = prefs['menu.close-tree'];
  document.getElementById('menu.close-window').checked = prefs['menu.close-window'];
  document.getElementById('menu.close-rights').checked = prefs['menu.close-rights'];
  document.getElementById('menu.close-lefts').checked = prefs['menu.close-lefts'];
  document.getElementById('menu.close-other-windows').checked = prefs['menu.close-other-windows'];
  document.getElementById('menu.close-tabs').checked = prefs['menu.close-tabs'];
  /* popup visibility */
  document.getElementById('popup.discard-tab').checked = prefs['popup.discard-tab'];
  document.getElementById('popup.discard-tree').checked = prefs['popup.discard-tree'];
  document.getElementById('popup.discard-window').checked = prefs['popup.discard-window'];
  document.getElementById('popup.discard-rights').checked = prefs['popup.discard-rights'];
  document.getElementById('popup.discard-lefts').checked = prefs['popup.discard-lefts'];
  document.getElementById('popup.discard-other-windows').checked = prefs['popup.discard-other-windows'];
  document.getElementById('popup.discard-tabs').checked = prefs['popup.discard-tabs'];
});

/* the group-collapse plug-in depends on the optional "tabGroups" permission;
   request it while the box gets checked and revoke it when the box gets
   unchecked. The request must happen before any await to preserve the
   user-gesture context of the change event */
document.getElementById('./plugins/group-collapse/core.js').addEventListener('change', e => {
  if (e.target.checked) {
    chrome.permissions.request({permissions: ['tabGroups']}).then(granted => {
      if (granted !== true) {
        e.target.checked = false;
        info.textContent = chrome.i18n.getMessage('options_plugin_group_collapse_permission');
        window.setTimeout(() => info.textContent = '', 5000);
      }
    }, () => {
      e.target.checked = false;
      info.textContent = chrome.i18n.getMessage('options_plugin_group_collapse_permission');
      window.setTimeout(() => info.textContent = '', 5000);
    });
  }
  else {
    chrome.permissions.remove({permissions: ['tabGroups']}, () => chrome.runtime.lastError);
  }
});

/* split a rule list on newlines and on commas that are not escaped by an odd number
   of backslashes; the popup escapes commas (and backslashes) of regular expressions */
const splitRules = value => {
  const rules = [];
  let start = 0;
  let escapes = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '\\') {
      escapes++;
      continue;
    }
    if ((c === ',' && escapes % 2 === 0) || c === '\n') {
      rules.push(value.slice(start, i));
      start = i + 1;
    }
    escapes = 0;
  }
  rules.push(value.slice(start));
  return rules;
};

/* read a list of rules; "https://www.example.com/page" is stored as "www.example.com",
   but not every entry that starts with "http" or "ftp" is a URL (e.g. httpbin.org) */
const readRules = id => splitRules(document.getElementById(id).value)
  .map(s => s.trim())
  .map(s => {
    try {
      return /^(http|ftp)/.test(s) && (new URL(s)).hostname || s;
    }
    catch (e) {
      return s;
    }
  })
  .filter((h, i, l) => h && l.indexOf(h) === i);

document.getElementById('save').addEventListener('click', () => {
  let period = document.getElementById('period').value;
  period = Number(period) * 60;
  period = Math.max(period, 0);
  let number = document.getElementById('number').value;
  number = Number(number);
  number = Math.max(number, 0);
  let mx = document.getElementById('max.single.discard').value;
  mx = Number(mx);
  mx = Math.max(mx, 1);

  let trash = document.getElementById('trash.period').value;
  trash = Number(trash);
  trash = Math.max(trash, 1);

  if (period !== 0) {
    period = Math.max(period, 60);
  }
  chrome.storage.local.set({
    'idle': document.getElementById('idle').checked,
    'idle-timeout': Math.max(1, Number(document.getElementById('idle-timeout').value)) * 60,
    period,
    number,
    'max.single.discard': mx,
    'trash.period': trash,
    'trash.unloaded': document.getElementById('trash.unloaded').checked,
    'mode': document.getElementById('url-based').checked ? 'url-based' : 'time-based',
    'click': document.getElementById('click').value,
    'audio': document.getElementById('audio').checked,
    'paused': document.getElementById('paused').checked,
    'pinned': document.getElementById('pinned').checked,
    'split-view': document.getElementById('split-view').checked,
    'form': document.getElementById('form').checked,
    'battery': document.getElementById('battery_enabled').checked,
    'online': document.getElementById('online').checked,
    'notification.permission': document.getElementById('notification.permission').checked,
    'page.context': document.getElementById('page.context').checked,
    'tab.context': document.getElementById('tab.context').checked,
    'link.context': document.getElementById('link.context').checked,
    'log': document.getElementById('log').checked,
    'external-discard': document.getElementById('external-discard').value,
    'external-allow': [...new Set(document.getElementById('external-allow').value
      .split(/[,\n]/).map(id => id.trim()).filter(Boolean))],
    'faqs': document.getElementById('faqs').checked,
    'favicon': document.getElementById('favicon').checked,
    'prepends': document.getElementById('prepends').value,
    'discard-protected-on-close': document.getElementById('discard-protected-on-close').checked,
    'go-hidden': document.getElementById('go-hidden').checked,
    'simultaneous-jobs': Math.max(1, Number(document.getElementById('simultaneous-jobs').value)),
    'whitelist': readRules('whitelist'),
    'whitelist-url': readRules('whitelist-url'),
    'force.hostnames': readRules('force.hostnames'),
    'memory-enabled': document.getElementById('memory-enabled').checked,
    'memory-value': Math.max(10, Number(document.getElementById('memory-value').value)),
    'startup-unpinned': document.getElementById('startup-unpinned').checked,
    'startup-pinned': document.getElementById('startup-pinned').checked,
    'startup-release-pinned': document.getElementById('startup-release-pinned').checked,
    /* plugins*/
    './plugins/dummy/core.js': document.getElementById('./plugins/dummy/core.js').checked,
    './plugins/blank/core.js': document.getElementById('./plugins/blank/core.js').checked,
    './plugins/focus/core.js': document.getElementById('./plugins/focus/core.js').checked,
    './plugins/trash/core.js': document.getElementById('./plugins/trash/core.js').checked,
    'trash.whitelist-url': readRules('trash.whitelist-url'),
    './plugins/force/core.js': document.getElementById('./plugins/force/core.js').checked,
    './plugins/next/core.js': document.getElementById('./plugins/next/core.js').checked,
    './plugins/previous/core.js': document.getElementById('./plugins/previous/core.js').checked,
    './plugins/new/core.js': document.getElementById('./plugins/new/core.js').checked,
    './plugins/unloaded/core.js': document.getElementById('./plugins/unloaded/core.js').checked,
    './plugins/youtube/core.js': document.getElementById('./plugins/youtube/core.js').checked,
    './plugins/group-collapse/core.js': document.getElementById('./plugins/group-collapse/core.js').checked,
    'group-collapse.period': (() => {
      const v = Number(document.getElementById('group-collapse.period').value);
      // zero is allowed for immediate discarding; fall back to the default on garbage
      return isNaN(v) ? 10 : Math.max(0, v);
    })(),
    'group-collapse.exceptions': document.getElementById('group-collapse.exceptions').value,
    /* menu visibility */
    'menu.discard-tab': document.getElementById('menu.discard-tab').checked,
    'menu.discard-tree': document.getElementById('menu.discard-tree').checked,
    'menu.discard-window': document.getElementById('menu.discard-window').checked,
    'menu.discard-rights': document.getElementById('menu.discard-rights').checked,
    'menu.discard-lefts': document.getElementById('menu.discard-lefts').checked,
    'menu.discard-other-windows': document.getElementById('menu.discard-other-windows').checked,
    'menu.discard-tabs': document.getElementById('menu.discard-tabs').checked,
    'menu.auto-discardable': document.getElementById('menu.auto-discardable').checked,
    'menu.allow-discardable': document.getElementById('menu.allow-discardable').checked,
    'menu.whitelist-domain': document.getElementById('menu.whitelist-domain').checked,
    'menu.release-tab': document.getElementById('menu.release-tab').checked,
    'menu.release-tree': document.getElementById('menu.release-tree').checked,
    'menu.release-window': document.getElementById('menu.release-window').checked,
    'menu.release-rights': document.getElementById('menu.release-rights').checked,
    'menu.release-lefts': document.getElementById('menu.release-lefts').checked,
    'menu.release-other-windows': document.getElementById('menu.release-other-windows').checked,
    'menu.release-tabs': document.getElementById('menu.release-tabs').checked,
    'menu.close-tab': document.getElementById('menu.close-tab').checked,
    'menu.close-tree': document.getElementById('menu.close-tree').checked,
    'menu.close-window': document.getElementById('menu.close-window').checked,
    'menu.close-rights': document.getElementById('menu.close-rights').checked,
    'menu.close-lefts': document.getElementById('menu.close-lefts').checked,
    'menu.close-other-windows': document.getElementById('menu.close-other-windows').checked,
    'menu.close-tabs': document.getElementById('menu.close-tabs').checked,
    /* popup visibility */
    'popup.discard-tab': document.getElementById('popup.discard-tab').checked,
    'popup.discard-tree': document.getElementById('popup.discard-tree').checked,
    'popup.discard-window': document.getElementById('popup.discard-window').checked,
    'popup.discard-rights': document.getElementById('popup.discard-rights').checked,
    'popup.discard-lefts': document.getElementById('popup.discard-lefts').checked,
    'popup.discard-other-windows': document.getElementById('popup.discard-other-windows').checked,
    'popup.discard-tabs': document.getElementById('popup.discard-tabs').checked
  }, () => {
    info.textContent = chrome.i18n.getMessage('options_save_msg');
    restore();
    window.setTimeout(() => info.textContent = '', 750);
  });
});

document.getElementById('support').addEventListener('click', () => chrome.tabs.create({
  url: chrome.runtime.getManifest().homepage_url + '?rd=donate'
}));

document.addEventListener('DOMContentLoaded', restore);

// reset
document.getElementById('reset').addEventListener('click', e => {
  if (e.detail === 1) {
    info.textContent = 'Double-click to reset!';
    window.setTimeout(() => info.textContent = '', 750);
  }
  else {
    chrome.storage.local.clear(() => {
      chrome.runtime.reload();
      window.close();
    });
  }
});
// rate
document.querySelector('#rate input').onclick = () => {
  let url = 'https://chrome.google.com/webstore/detail/auto-tab-discard/jhnleheckmknfcgijgkadoemagpecfol/reviews';
  if (isFirefox) {
    url = 'https://addons.mozilla.org/firefox/addon/auto-tab-discard/reviews/';
  }
  else if (isEdge) {
    url = 'https://microsoftedge.microsoft.com/addons/detail/nfkkljlcjnkngcmdpcammanncbhkndfe';
  }
  chrome.tabs.create({
    url
  });
};

// export
document.getElementById('export').addEventListener('click', () => {
  chrome.storage.local.get(null, prefs => {
    const text = JSON.stringify({
      'chrome.storage.local': prefs
    }, null, '  ');
    const blob = new Blob([text], {type: 'application/json'});
    const objectURL = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), {
      href: objectURL,
      type: 'application/json',
      download: 'auto-tab-discard-preferences.json'
    }).dispatchEvent(new MouseEvent('click'));
    setTimeout(() => URL.revokeObjectURL(objectURL));
  });
});
// import
document.getElementById('import').addEventListener('click', () => {
  const fileInput = document.createElement('input');
  fileInput.style.display = 'none';
  fileInput.type = 'file';
  fileInput.accept = '.json';
  fileInput.acceptCharset = 'utf-8';

  document.body.appendChild(fileInput);
  fileInput.initialValue = fileInput.value;
  fileInput.onchange = () => {
    if (fileInput.value !== fileInput.initialValue) {
      const file = fileInput.files[0];
      if (file.size > 100e6) {
        console.warn('100MB backup? I don\'t believe you.');
        return;
      }
      const reader = new FileReader();
      reader.onloadend = event => {
        fileInput.remove();
        const json = JSON.parse(event.target.result);
        chrome.storage.local.clear(() => {
          chrome.storage.local.set(json['chrome.storage.local'], () => {
            chrome.runtime.reload();
            window.close();
          });
        });
      };
      reader.readAsText(file, 'utf-8');
    }
  };
  fileInput.click();
});
// links
for (const a of [...document.querySelectorAll('[data-href]')]) {
  if (a.hasAttribute('href') === false) {
    a.href = chrome.runtime.getManifest().homepage_url + '#' + a.dataset.href;
  }
}

/* Public extension API grants. All validation and active state belong to the
   worker module; this page edits the grant table through its internal API. */
{
  const GRANTS = {
    control: 'options_api_pause',
    run: 'options_api_run',
    bypass: 'options_api_bypass',
    review: 'options_api_review',
    manual: 'options_api_manual',
    direct: 'options_api_direct'
  };
  const DEFAULTS = {
    control: true,
    run: true,
    bypass: false,
    review: true,
    manual: false,
    direct: true
  };
  const container = document.getElementById('api-grants');
  const runtime = document.getElementById('api-runtime');
  const input = document.getElementById('api-extension-id');
  let entries = [];
  let state = null;

  const call = (method, params) => new Promise(resolve => {
    chrome.runtime.sendMessage({method, params}, response => {
      if (chrome.runtime.lastError) {
        resolve({ok: false, error: {message: chrome.runtime.lastError.message}});
      }
      else {
        resolve(response || {ok: false, error: {message: 'No response'}});
      }
    });
  });

  const text = (key, fallback, values) => chrome.i18n.getMessage(key, values) || fallback;
  document.querySelectorAll('[data-api-i18n]').forEach(element => {
    const key = element.dataset.apiI18n;
    const prop = element.dataset.apiI18nProp || 'textContent';
    element[prop] = text(key, element[prop]);
  });

  const render = () => {
    container.textContent = '';
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = text('options_api_empty', 'No extensions are authorized for the public API.');
      container.appendChild(empty);
    }
    for (const entry of entries) {
      const box = document.createElement('div');
      box.className = 'api-grant';
      const header = document.createElement('div');
      header.className = 'api-grant-header';
      const id = document.createElement('strong');
      id.textContent = entry.id;
      const remove = document.createElement('input');
      remove.type = 'button';
      remove.value = text('options_api_remove', 'Remove');
      remove.addEventListener('click', () => {
        entries = entries.filter(item => item !== entry);
        save();
      });
      header.append(id, remove);
      box.appendChild(header);
      for (const [grant, key] of Object.entries(GRANTS)) {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = entry.grants[grant] === true;
        checkbox.dataset.grant = grant;
        checkbox.dataset.extension = entry.id;
        checkbox.addEventListener('change', () => {
          entry.grants[grant] = checkbox.checked;
          save();
        });
        label.append(checkbox, document.createTextNode(' ' + text(key, grant)));
        box.appendChild(label);
      }
      container.appendChild(box);
    }

    runtime.textContent = '';
    if (state && state.active) {
      if (state.pausedExtensions.length) {
        const paused = document.createElement('div');
        paused.textContent = text('options_api_paused_by', 'Automatic discarding is paused by: $IDS$', [state.pausedExtensions.join(', ')])
          .replace('$IDS$', state.pausedExtensions.join(', '));
        runtime.appendChild(paused);
      }
      const guards = document.createElement('div');
      guards.textContent = text('options_api_guards', 'Active review registrations: $COUNT$', [String(state.guards)])
        .replace('$COUNT$', String(state.guards));
      runtime.appendChild(guards);
    }
  };

  const save = async () => {
    const response = await call('api.options.save', {
      grants: entries.map(entry => ({id: entry.id, grants: {...entry.grants}}))
    });
    if (response.ok) {
      state = response.result;
      entries = response.result.grants;
    }
    else {
      info.textContent = response.error.message;
    }
    render();
  };

  const load = async () => {
    const response = await call('api.options.get');
    if (response.ok) {
      state = response.result;
      entries = response.result.grants;
    }
    render();
  };

  document.getElementById('api-add').addEventListener('click', () => {
    const id = input.value.trim();
    if (!id) {
      info.textContent = text('options_api_invalid', 'Enter a non-empty extension ID.');
      return;
    }
    if (!entries.some(entry => entry.id === id)) {
      entries.push({id, grants: {...DEFAULTS}});
    }
    input.value = '';
    save();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      document.getElementById('api-add').click();
    }
  });
  document.getElementById('api-resume').addEventListener('click', async () => {
    const response = await call('api.options.resume');
    if (response.ok) {
      state = response.result;
      entries = response.result.grants;
    }
    render();
  });

  load();
}
