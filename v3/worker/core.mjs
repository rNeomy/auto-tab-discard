import {log, query} from './core/utils.mjs';
import {prefs, storage} from './core/prefs.mjs';
import {starters} from './core/startup.mjs';
import {discard} from './core/discard.mjs';
import {navigate} from './core/navigate.mjs';
import {number} from './modes/number.mjs';
import './menu.mjs';

/*
  remote access

  request = {
    method: 'discard',
    query, {}, // query to find tabs with chrome.tabs
    forced: false // whether or not to filter pages
  }

  "url" and "title" are rejected. The browser only lets an extension filter tabs by
  these with the "tabs" or a host permission, and the reply would tell the caller
  which tabs matched.
*/

const privileged = ['url', 'title'];

chrome.runtime.onMessageExternal.addListener((request, sender, response) => {
  if (request?.method === 'memory-pressure') {
    if (!sender.id || sender.tab || !['warning', 'critical'].includes(request.level)) {
      return;
    }
    // The companion can signal pressure, never select tabs or override preferences.
    number.pressure(sender.id, request.level).then(response, () => response(false));
    return true;
  }
  if (request?.method !== 'discard') {
    return;
  }

  storage({'external-discard': 'reject-all', 'external-allow': []}).then(async (prefs = {}) => {
    const policy = prefs['external-discard'];
    const allowed = prefs['external-allow'];
    const listed = Array.isArray(allowed) && allowed.includes(sender.id);
    if (!sender.id || (policy !== 'allow-all' && !(policy === 'allow-list' && listed))) {
      log('onMessageExternal request rejected', sender.id);
      response({
        error: 'denied',
        message: sender.id ? `Add your extension ID (${sender.id}) to the allow list in Auto Tab Discard options` :
          'External discard requests must come from an extension'
      });
      return;
    }

    log('onMessageExternal request received', request);

    if (Object.keys(request.query || {}).some(key => privileged.includes(key))) {
      log('onMessageExternal request rejected', sender.id);
      response({
        error: 'denied',
        message: 'query.url and query.title are not allowed in external discard requests'
      });
      return;
    }

    let tbs = await query(request.query) || [];
    if (request.forced !== true) {
      tbs = tbs.filter(({url = '', discarded, active}) => (url.startsWith('http') ||
        url.startsWith('ftp')) && !discarded && !active);
    }
    tbs.forEach(discard);

    response(tbs.map(t => t.id));
  });
  return true;
});

chrome.runtime.onMessage.addListener((request, sender, resposne) => {
  log('onMessage request received', request);
  const {method} = request;
  if (method === 'discard.on.load') { // for links after initial load
    discard(sender.tab);
  }
  else if (method === 'storage') {
    Promise.all([
      storage(request.managed || {}, 'managed'),
      storage(request.session || {}, 'session')
    ]).then(a => Object.assign(...a)).then(resposne);

    return true;
  }
});

// left-click action
const popup = () => chrome.action.setPopup({
  popup: prefs.click === 'click.popup' ? '/data/popup/index.html' : ''
});
starters.push(() => popup());
storage.on('click', () => popup());

// idle timeout
starters.push(() => {
  chrome.idle.setDetectionInterval(prefs['idle-timeout']);
});
storage.on('idle-timeout', () => {
  chrome.idle.setDetectionInterval(prefs['idle-timeout']);
});

// badge
starters.push(() => chrome.action.setBadgeBackgroundColor({
  color: '#666'
}));

/* FAQs & Feedback */
{
  const {management, runtime: {onInstalled, setUninstallURL, getManifest}, tabs} = chrome;
  if (navigator.webdriver !== true) {
    const page = getManifest().homepage_url;
    const {name, version} = getManifest();
    onInstalled.addListener(({reason, previousVersion}) => {
      management.getSelf(({installType}) => installType === 'normal' && storage({
        'faqs': true,
        'last-update': 0
      }).then(prefs => {
        if (reason === 'install' || (prefs.faqs && reason === 'update')) {
          const doUpdate = (Date.now() - prefs['last-update']) / 1000 / 60 / 60 / 24 > 45;
          if (doUpdate && previousVersion !== version) {
            tabs.query({active: true, currentWindow: true}, tbs => tabs.create({
              url: page + '?version=' + version + (previousVersion ? '&p=' + previousVersion : '') + '&type=' + reason,
              active: reason === 'install',
              ...(tbs && tbs.length && {index: tbs[0].index + 1})
            }));
            chrome.storage.local.set({'last-update': Date.now()});
          }
        }
      }));
    });
    setUninstallURL(page + '?rd=feedback&name=' + encodeURIComponent(name) + '&version=' + version);
  }
}
