const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../v3/worker/core/api.js'), 'utf8')
  .replace(/^import .*;$/gm, '')
  .replace(/^export .*;$/gm, '');

const ext = 'companion@example';
const ext2 = 'other@example';
const defaults = {
  control: true,
  run: true,
  bypass: false,
  review: true,
  manual: false,
  direct: true
};

function fixture(options = {}) {
  const local = {
    'api.grants': options.grants || [],
    'api.pauses': options.pauses || [],
    'tmp_disable': 0,
    'external-discard': options.externalDiscard || 'reject-all',
    'external-allow': options.externalAllow || []
  };
  const session = {};
  const listeners = {external: null, internal: null};
  const performed = [];
  const titles = [];
  let external;
  let internal;
  let refresh = 0;
  const queries = [];
  const tabs = options.tabs || [
    {id: 1, windowId: 1, active: false, discarded: false, autoDiscardable: true,
      url: 'https://one.example/', title: 'One', pinned: false, audible: false, incognito: false},
    {id: 2, windowId: 1, active: false, discarded: false, autoDiscardable: true,
      url: 'https://two.example/', title: 'Two', pinned: true, audible: false, incognito: false}
  ];
  let guardHandler = options.guardHandler || (() => ({ok: true, result: {deny: []}}));
  let roundHandler = options.roundHandler || (() => ({ok: true, result: {allow: true}}));
  let check = options.check || (() => Promise.resolve());

  const noop = () => {};
  const listener = {addListener: fn => {
    if (listeners.external === null) listeners.external = fn;
    else listeners.internal = fn;
  }};
  const chrome = {
    runtime: {
      id: 'auto-tab-discard',
      getManifest: () => ({version: '0.0.1'}),
      getURL: path => 'chrome-extension://auto-tab-discard' + path,
      onMessageExternal: listener,
      onMessage: listener,
      sendMessage: (id, request) => {
        if (request.method === 'guard.round') {
          return Promise.resolve(roundHandler(id, request));
        }
        return Promise.resolve(guardHandler(id, request));
      }
    },
    storage: {
      local: {
        get: async keys => {
          if (typeof keys === 'string') return {[keys]: local[keys]};
          const result = {};
          if (keys && typeof keys === 'object' && !Array.isArray(keys)) {
            for (const [key, fallback] of Object.entries(keys)) {
              result[key] = Object.hasOwn(local, key) ? local[key] : fallback;
            }
          }
          else {
            for (const key of keys || Object.keys(local)) result[key] = local[key];
          }
          return result;
        },
        set: async values => Object.assign(local, values)
      },
      session: {
        get: async keys => {
          const result = {};
          for (const key of Object.keys(keys || {})) {
            result[key] = Object.hasOwn(session, key) ? session[key] : keys[key];
          }
          return result;
        },
        set: async values => Object.assign(session, values)
      },
      managed: {get: async defaults => defaults},
      onChanged: listener
    },
    tabs: {
      query: async query => {
        queries.push(query);
        return tabs.filter(tab => Object.entries(query || {}).every(([key, value]) => tab[key] === value));
      },
      get: async id => tabs.find(tab => tab.id === id)
    },
    scripting: {executeScript: async () => [{result: {forms: false}}]},
    action: {
      setTitle: ({title}) => titles.push(title),
      setIcon: noop
    },
    i18n: {
      getMessage: (key, values) => {
        const id = values && values[0];
        if (key === 'api_status_blocked') return 'Not discarded: blocked by extension ' + id;
        if (key === 'api_status_waiting') return 'Waiting for extension ' + id;
        return '';
      }
    }
  };
  const sandbox = {
    chrome,
    crypto: require('node:crypto').webcrypto,
    setTimeout: options.fastTimeout ? fn => {
      Promise.resolve().then(fn);
      return 1;
    } : setTimeout,
    clearTimeout,
    console
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.api = api;', context);
  const api = context.api;
  api.attach({
    check: async (filter, ops, reason) => check(ops, reason, api),
    perform: tab => performed.push(tab.id),
    refresh: () => refresh++,
    refreshTab: tabId => {
      const status = api.statusDisplay(tabId);
      if (status) titles.push(status.title);
    }
  });

  const request = (method, params, sender = ext, id = undefined) => new Promise(resolve => {
    if (!listeners.external) throw new Error('external listener is not registered');
    let settled = false;
    const done = value => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const async = listeners.external({method, id, params}, {id: sender}, done);
    if (async !== true) done(undefined);
  });
  const optionsCall = (method, params) => new Promise(resolve => {
    const async = listeners.internal({method, params}, {
      id: 'auto-tab-discard',
      url: 'chrome-extension://auto-tab-discard/data/options/index.html'
    }, resolve);
    if (async !== true) resolve(undefined);
  });
  const saved = async grants => {
    const response = await optionsCall('api.options.save', {grants});
    assert.equal(response.ok, true);
    return response.result;
  };
  return {
    api, local, session, performed, titles, queries, request, options: optionsCall, saved,
    setHandlers ({guard, round, checker} = {}) {
      if (guard) guardHandler = guard;
      if (round) roundHandler = round;
      if (checker) check = checker;
    },
    refreshCount: () => refresh,
    setTitleText: value => titles.push(value)
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('no authorized extension keeps the old path and performs no API work', async () => {
  const f = fixture();
  await tick();
  assert.equal(f.api.active(), false);
  assert.deepEqual([...await f.api.submit(null, [{id: 1, url: 'https://one.example/'}])], [1]);
  assert.deepEqual(f.performed, [1]);
  const token = await f.api.beginRound('number/1');
  assert.equal(token.allowed, true);
  assert.deepEqual(f.queries, []);
  assert.deepEqual(f.titles, []);
});

test('an authorized extension can pause and resume only its own pause', async () => {
  const f = fixture();
  await tick();
  assert.equal((await f.request('automatic.disable')).error.code, 'denied');
  await f.saved([{id: ext, grants: defaults}]);
  assert.equal(f.api.active(), true);
  assert.equal(f.api.automaticPaused(), false);

  assert.equal((await f.request('automatic.disable', {}, ext)).ok, true);
  assert.equal(f.api.automaticPaused(), true);
  assert.deepEqual([...await f.api.submit(null, [{id: 1}], {}, {trigger: 'automatic'})], []);
  await f.saved([{id: ext, grants: defaults}, {id: ext2, grants: defaults}]);
  await f.request('automatic.disable', {}, ext2);
  assert.equal((await f.request('automatic.enable', {}, ext)).ok, true);
  assert.equal(f.api.automaticPaused(), true);

  const resumed = await f.options('api.options.resume');
  assert.equal(resumed.ok, true);
  assert.equal(f.api.automaticPaused(), false);
  assert.ok(f.refreshCount() > 0);
  assert.deepEqual([...await f.api.submit(null, [{id: 1}], {}, {trigger: 'automatic'})], [1]);
});

test('round guards can cancel a round before evaluation', async () => {
  const f = fixture({
    grants: [{id: ext, grants: defaults}],
    roundHandler: () => ({ok: true, result: {allow: false}})
  });
  const registration = await f.request('guard.register', {round: true});
  assert.equal(registration.ok, true);
  const token = await f.api.beginRound('number/1');
  assert.equal(token.allowed, false);
  assert.equal(f.queries.length, 1);
  assert.deepEqual({...f.queries[0]}, {});
  assert.deepEqual(f.performed, []);
});

test('candidate guards receive one batch and can withhold selected tabs', async () => {
  const f = fixture({
    grants: [{id: ext, grants: defaults}],
    guardHandler: (id, request) => ({
      ok: true,
      result: {deny: request.params.candidates.filter(tab => tab.id === 2).map(tab => tab.id)}
    })
  });
  await f.request('guard.register', {});
  const token = await f.api.beginRound('number/1');
  const ids = await f.api.submit(token, [
    {id: 1, url: 'https://one.example/', title: 'One'},
    {id: 2, url: 'https://two.example/', title: 'Two'}
  ], {}, {trigger: 'automatic'});
  assert.deepEqual([...ids], [1]);
  assert.deepEqual(f.performed, [1]);
  assert.match(f.titles.at(-1), new RegExp(ext));
});

test('a missing guard answer denies every candidate offered to it', async () => {
  const f = fixture({
    grants: [{id: ext, grants: defaults}],
    fastTimeout: true,
    guardHandler: () => new Promise(() => {})
  });
  await f.request('guard.register', {});
  const token = await f.api.beginRound('number/1');
  const ids = await f.api.submit(token, [{id: 1, url: 'https://one.example/'}], {}, {trigger: 'automatic'});
  assert.deepEqual([...ids], []);
  assert.deepEqual(f.performed, []);
});

test('manual review requires its separate, default-off grant', async () => {
  const f = fixture();
  await tick();
  await f.saved([{id: ext, grants: defaults}]);
  assert.equal((await f.request('guard.register', {classes: ['manual']})).error.code, 'denied');
  const grants = {...defaults, manual: true};
  await f.saved([{id: ext, grants}]);
  let asks = 0;
  f.setHandlers({guard: () => {
    asks += 1;
    return {ok: true, result: {deny: []}};
  }});
  assert.equal((await f.request('guard.register', {classes: ['manual']})).ok, true);
  await f.api.submit(null, [{id: 1, url: 'https://one.example/'}], {}, {manual: true, trigger: 'menu'});
  assert.equal(asks, 1);
  assert.deepEqual(f.performed, [1]);
});

test('run.once applies limits and restrictions, is rate limited, and reports a summary', async () => {
  const f = fixture({
    grants: [{id: ext, grants: defaults}],
    tabs: [
      {id: 1, windowId: 1, active: false, discarded: false, autoDiscardable: true, pinned: false,
        url: 'https://one.example/', title: 'One'},
      {id: 2, windowId: 1, active: false, discarded: false, autoDiscardable: true, pinned: true,
        url: 'https://two.example/', title: 'Two'},
      {id: 3, windowId: 1, active: false, discarded: false, autoDiscardable: true, pinned: false,
        url: 'https://three.example/', title: 'Three'}
    ]
  });
  f.setHandlers({checker: async (ops, reason, api) => {
    const token = await api.beginRound(reason, ops);
    assert.equal(token.allowed, true);
    await api.submit(token, [
      {id: 1, windowId: 1, url: 'https://one.example/', pinned: false},
      {id: 2, windowId: 1, url: 'https://two.example/', pinned: true}
    ], ops, {trigger: 'automatic'});
    await api.submit(token, [{id: 3, windowId: 1, url: 'https://three.example/', pinned: false}], ops, {trigger: 'automatic'});
  }});

  const first = await f.request('run.once', {
    maxTabs: 2,
    restrictions: ['skip-pinned']
  }, ext, 'request-1');
  assert.equal(first.ok, true);
  await tick();
  const result = await f.request('run.get', {runId: first.result.runId});
  assert.equal(result.result.state, 'completed');
  assert.deepEqual(f.performed, [1, 3]);
  assert.equal(result.result.summary.discarded, 2);
  assert.equal(result.result.summary.considered, 2);

  const duplicate = await f.request('run.once', {
    maxTabs: 2,
    restrictions: ['skip-pinned']
  }, ext, 'request-1');
  assert.equal(duplicate.result.runId, first.result.runId);
  const limited = await f.request('run.once', {}, ext, 'request-2');
  assert.equal(limited.error.code, 'rate_limited');
  assert.ok(limited.error.retryAfter > 0);
});

test('eligibility bypass is denied without its grant and the grant is independent', async () => {
  const f = fixture({grants: [{id: ext, grants: {...defaults, bypass: false}}]});
  const denied = await f.request('run.once', {bypass: ['eligibility']});
  assert.equal(denied.error.code, 'denied');
  await f.saved([{id: ext, grants: {...defaults, bypass: true}}]);
  f.setHandlers({checker: async () => {}});
  const allowed = await f.request('run.once', {bypass: ['eligibility'], maxTabs: 1}, ext, 'bypass-1');
  assert.equal(allowed.ok, true);
  await tick();
  const result = await f.request('run.get', {runId: allowed.result.runId});
  assert.equal(result.result.state, 'completed');
});

test('automatic guards do not review a legacy direct discard', async () => {
  const f = fixture({
    grants: [
      {id: ext, grants: defaults},
      {id: ext2, grants: defaults}
    ],
    guardHandler: () => ({ok: true, result: {deny: [1, 2]}})
  });
  await f.request('guard.register', {});
  const reply = await new Promise(resolve => {
    f.api._test.externalListener({
      method: 'discard',
      query: {windowId: 1},
      forced: true
    }, {id: ext2}, resolve);
  });
  assert.deepEqual([...reply], [1, 2]);
  assert.deepEqual(f.performed, [1, 2]);
});

test('a manual guard can withhold IDs from a legacy direct discard', async () => {
  const f = fixture({
    grants: [
      {id: ext, grants: {...defaults, manual: true}},
      {id: ext2, grants: defaults}
    ],
    guardHandler: (id, request) => ({
      ok: true,
      result: {deny: request.params.candidates.filter(tab => tab.id === 2).map(tab => tab.id)}
    })
  });
  await f.request('guard.register', {classes: ['manual']});
  const reply = await new Promise(resolve => {
    f.api._test.externalListener({
      method: 'discard',
      query: {windowId: 1},
      forced: true
    }, {id: ext2}, resolve);
  });
  assert.deepEqual([...reply], [1, 2]);
  assert.deepEqual(f.performed, [1]);
  assert.match(f.titles.at(-1), new RegExp(ext));
});

test('old allow-list access survives a new direct grant being unchecked', async () => {
  const f = fixture({
    grants: [{id: ext2, grants: {...defaults, direct: false}}],
    externalDiscard: 'allow-list',
    externalAllow: [ext2]
  });
  const reply = await new Promise(resolve => {
    f.api._test.externalListener({
      method: 'discard',
      query: {windowId: 1}
    }, {id: ext2}, resolve);
  });
  assert.deepEqual([...reply], [1, 2]);
  assert.deepEqual(f.performed, [1, 2]);
});

test('legacy forced requests still return every matched ID', async () => {
  const f = fixture({
    grants: [{id: ext, grants: defaults}],
    tabs: [
      {id: 1, windowId: 1, active: true, discarded: false, autoDiscardable: true, url: 'https://one.example/', title: 'One'},
      {id: 2, windowId: 1, active: false, discarded: true, autoDiscardable: true, url: 'https://two.example/', title: 'Two'}
    ]
  });
  const reply = await new Promise(resolve => {
    f.api._test.externalListener({
      method: 'discard',
      query: {windowId: 1},
      forced: true
    }, {id: ext}, resolve);
  });
  assert.deepEqual([...reply], [1, 2]);
  assert.deepEqual(f.performed, [1, 2]);
});


test('revoking review permission removes registrations and cancels pending questions', async () => {
  const f = fixture({
    grants: [{id: ext, grants: defaults}],
    guardHandler: () => new Promise(() => {})
  });
  await f.request('guard.register', {});
  const pending = f.api.submit(null, [{id: 1, url: 'https://one.example/'}], {}, {trigger: 'automatic'});
  await tick();
  await f.saved([]);
  assert.deepEqual([...await pending], []);
  assert.deepEqual(f.performed, []);
  assert.equal(f.api.active(), false);
});

test('a requested run works while automatic discarding is paused', async () => {
  const f = fixture({grants: [{id: ext, grants: defaults}]});
  await f.request('automatic.disable');
  assert.equal(f.api.automaticPaused(), true);
  f.setHandlers({checker: async (ops, reason, api) => {
    const token = await api.beginRound(reason, ops);
    assert.equal(token.allowed, true);
    await api.submit(token, [{id: 1, windowId: 1, url: 'https://one.example/'}], ops, {trigger: 'automatic'});
  }});
  const run = await f.request('run.once', {}, ext, 'paused-run');
  assert.equal(run.ok, true);
  await tick();
  assert.deepEqual(f.performed, [1]);
});
