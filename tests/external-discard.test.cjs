const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = fs.readFileSync(path.join(__dirname, '../v3/worker/core.mjs'), 'utf8')
  .replace(/^import .*;$/gm, '');
const apiSource = fs.readFileSync(path.join(__dirname, '../v3/worker/core/api.js'), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export .*;$/gm, '');

const extension = 'other@extension';
const positional = {method: 'discard', query: {windowId: 1, index: 1}};

function fixture(settings = {}) {
  const tabs = [
    {id: 1, windowId: 1, index: 0, active: true, discarded: false, autoDiscardable: true, url: 'https://mail.example.com/', title: 'Inbox'},
    {id: 2, windowId: 1, index: 1, active: false, discarded: false, autoDiscardable: true, url: 'https://bank.example.com/', title: 'Bank'},
    {id: 3, windowId: 1, index: 2, active: false, discarded: false, autoDiscardable: true, url: 'https://news.example.com/', title: 'News'}
  ];
  const queried = [];
  const discarded = [];
  let external;
  const noop = () => {};
  const listener = {addListener: noop};
  const local = {...settings};
  const storage = Object.assign(defaults => Promise.resolve({...defaults, ...settings}), {on: noop});
  const sandbox = {
    console,
    navigator: {webdriver: true},
    log: noop,
    prefs: {},
    storage,
    starters: [],
    discard: tab => discarded.push(tab.id),
    discardPhysical: tab => discarded.push(tab.id),
    navigate: noop,
    icon: {refresh: noop, setStatusResolver: noop, reset: noop, disabled: noop},
    number: {pressure: async (id, level) => id === extension && level === "warning",check: noop, refresh: noop},
    query: q => {
      queried.push(q);
      return Promise.resolve(tabs.filter(t => Object.entries(q || {}).every(([k, v]) => t[k] === v)));
    },
    setTimeout,
    clearTimeout,
    crypto: require('node:crypto').webcrypto,
    chrome: {
      runtime: {
        id: 'auto-tab-discard',
        getManifest: () => ({version: '0.0.1'}),
        getURL: path => 'chrome-extension://auto-tab-discard' + path,
        sendMessage: async () => { throw new Error('no extension'); },
        onMessageExternal: {addListener: fn => external = fn},
        onMessage: listener
      },
      tabs: {
        query: async q => tabs.filter(t => Object.entries(q || {}).every(([k, v]) => t[k] === v)),
        get: async id => tabs.find(t => t.id === id)
      },
      storage: {
        local: {
          get: async keys => {
            const result = {};
            for (const key of Object.keys(keys || {})) {
              result[key] = Object.hasOwn(local, key) ? local[key] : keys[key];
            }
            return result;
          },
          set: async values => Object.assign(local, values)
        },
        session: {
          get: async keys => ({...keys}),
          set: async () => {}
        },
        managed: {get: (keys, cb) => cb(keys)}
      },
      action: {setPopup: noop, setBadgeBackgroundColor: noop, setTitle: noop},
      idle: {setDetectionInterval: noop},
      i18n: {getMessage: () => ''}
    }
  };
  vm.runInContext(apiSource + '\nthis.api = api;', vm.createContext(sandbox));
  vm.runInContext(core, vm.createContext(sandbox));
  const send = (request, sender = {id: extension}) => new Promise(resolve => {
    const async = external(request, sender, resolve);
    if (async !== true) resolve(undefined);
  });
  return {send, queried, discarded};
}

test('pressure accepts only extension signals and never forwards tab selectors', async () => {
  const {send, queried, discarded} = fixture();
  const signal = {method: 'memory-pressure', level: 'warning', forced: true, query: {active: true}};
  assert.equal(await send(signal), true);
  assert.equal(await send(signal, {id: extension, tab: {id: 5}}), undefined);
  assert.equal(await send({...signal, level: 'normal'}), undefined);
  assert.deepEqual(queried, []);
  assert.deepEqual(discarded, []);
});

test('a listed extension can discard a tab by position', {timeout: 2000}, async () => {
  const {send, discarded} = fixture({'external-discard': 'allow-list', 'external-allow': [extension]});
  const reply = await send(positional);
  assert.deepEqual([...reply], [2]);
  assert.deepEqual(discarded, [2]);
});

test('allow all permits an unlisted extension and returns an empty array for no matches', {timeout: 2000}, async () => {
  const {send, discarded} = fixture({'external-discard': 'allow-all'});
  assert.deepEqual([...await send({method: 'discard', query: {windowId: 1, index: 9}})], []);
  assert.deepEqual([...await send(positional)], [2]);
  assert.deepEqual(discarded, [2]);
});

for (const [scenario, settings] of [
  ['missing preferences', {}],
  ['reject all even with a matching list entry', {'external-discard': 'reject-all', 'external-allow': [extension]}],
  ['an unlisted extension', {'external-discard': 'allow-list', 'external-allow': ['trusted@extension']}],
  ['an invalid list', {'external-discard': 'allow-list', 'external-allow': extension}],
  ['an unknown policy', {'external-discard': 'unknown', 'external-allow': [extension]}]
]) {
  test(`${scenario} denies discard before tabs are queried`, {timeout: 2000}, async () => {
    const {send, queried, discarded} = fixture(settings);
    const reply = await send(positional);
    assert.equal(reply.error, 'denied');
    assert.match(reply.message, /other@extension/);
    assert.deepEqual(queried, []);
    assert.deepEqual(discarded, []);
  });
}

test('allow all still requires an extension sender', {timeout: 2000}, async () => {
  const {send, queried} = fixture({'external-discard': 'allow-all'});
  assert.equal((await send(positional, {})).error, 'denied');
  assert.deepEqual(queried, []);
});

for (const [key, value] of [
  ['url', 'https://bank.example.com/'],
  ['title', 'Bank']
]) {
  test(`query by ${key} from another extension is rejected before tabs are queried`, {timeout: 2000}, async () => {
    const {send, queried, discarded} = fixture({'external-discard': 'allow-all'});
    const reply = await send({method: 'discard', query: {[key]: value}, forced: true});
    assert.equal(reply.error, 'denied');
    assert.equal(reply.message, 'query.url and query.title are not allowed in external discard requests');
    assert.deepEqual(queried, []);
    assert.deepEqual(discarded, []);
  });
}
