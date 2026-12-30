const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const loadPlugin = (file, sandbox) => {
  const code = fs.readFileSync(path.join(__dirname, '../v3/worker/plugins', file), 'utf8')
    .replace(/^import .*;$/gm, '')
    .replace(/^export default \{[\s\S]*?\};$/m, '') + '\nthis.plugin = {enable, disable};';
  vm.runInContext(code, vm.createContext(sandbox));
  return sandbox.plugin;
};

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await tick();
  }
};

const event = listeners => ({
  addListener: fn => listeners.push(fn),
  removeListener: fn => {
    const index = listeners.indexOf(fn);
    if (index !== -1) {
      listeners.splice(index, 1);
    }
  }
});

function focusFixture() {
  const focusChanged = [];
  const reloaded = [];
  let queryImpl = () => Promise.resolve([]);
  const sandbox = {
    console,
    log: () => {},
    pluginFilters: {},
    query: opts => queryImpl(opts),
    chrome: {
      windows: {
        WINDOW_ID_NONE: -1,
        onFocusChanged: event(focusChanged)
      },
      tabs: {
        reload: id => reloaded.push(id)
      }
    }
  };
  const plugin = loadPlugin('focus/core.mjs', sandbox);
  return {
    plugin,
    focusChanged,
    reloaded,
    pluginFilters: sandbox.pluginFilters,
    query: impl => {
      queryImpl = impl;
    }
  };
}

function forceFixture({tabs = [], prefs = {}, sessionWhitelist = [], onDiscard = () => {}} = {}) {
  const activated = [];
  const discarded = [];
  let storageCalls = 0;
  const discardById = async id => {
    discarded.push(id);
    tabs.find(tab => tab.id === id).discarded = true;
    await onDiscard(id);
  };
  const sandbox = {
    console,
    URL,
    log: () => {},
    match: (rules, hostname) => rules.includes(hostname),
    query: async opts => tabs.filter(tb => (opts.active === undefined || opts.active === !!tb.active) &&
      opts.discarded === !!tb.discarded && opts.url.includes(`*://${new URL(tb.url).hostname}/*`))
      .map(tab => ({...tab})),
    storage: async (defaults, type) => {
      storageCalls++;
      if (type === 'session') {
        return {...defaults, 'whitelist.session': sessionWhitelist};
      }
      return {...defaults, 'force.hostnames': ['example.com'], ...prefs};
    },
    discard: tb => discardById(tb.id),
    chrome: {
      tabs: {
        onActivated: event(activated),
        discard: discardById
      }
    }
  };
  const plugin = loadPlugin('force/core.mjs', sandbox);
  return {
    plugin,
    activated,
    discarded,
    storageCalls: () => storageCalls
  };
}

function tabActivatedFixture(name) {
  const activated = [];
  const gets = [];
  const reloaded = [];
  let queryImpl = () => Promise.resolve([]);
  const sandbox = {
    console,
    log: () => {},
    query: opts => queryImpl(opts),
    chrome: {
      tabs: {
        onActivated: event(activated),
        get: (id, callback) => {
          gets.push(id);
          callback({id, index: 5});
        },
        reload: id => reloaded.push(id)
      }
    }
  };
  const plugin = loadPlugin(`${name}/core.mjs`, sandbox);
  return {
    plugin,
    activated,
    gets,
    reloaded,
    query: impl => {
      queryImpl = impl;
    }
  };
}

test('focus registers the focus listener synchronously and queues early events', async () => {
  const f = focusFixture();
  assert.equal(typeof f.plugin.enable, 'function');
  assert.equal(f.focusChanged.length, 1);

  f.query(opts => Promise.resolve(
    opts.windowId === undefined ? [] : [{id: 42, windowId: opts.windowId}]
  ));

  f.focusChanged[0]?.(5);
  await flush();
  assert.deepEqual(f.reloaded, []);

  f.plugin.enable();
  await flush();
  assert.deepEqual(f.reloaded, [42]);
  assert.equal(typeof f.pluginFilters['./plugins/focus/core.js'], 'object');
});

test('focus drops queued events when resolved to disabled', async () => {
  const f = focusFixture();
  f.query(opts => Promise.resolve(
    opts.windowId === undefined ? [] : [{id: 42, windowId: opts.windowId}]
  ));

  f.focusChanged[0]?.(5);
  f.plugin.disable();
  f.plugin.enable();
  await flush();
  assert.deepEqual(f.reloaded, []);
  assert.equal(typeof f.pluginFilters['./plugins/focus/core.js'], 'object');
});

test('focus keeps its listener registered while disabled', async () => {
  const f = focusFixture();
  f.query(opts => Promise.resolve(
    opts.windowId === undefined ? [] : [{id: 42, windowId: opts.windowId}]
  ));
  f.plugin.enable();
  await flush();

  f.plugin.disable();
  assert.equal(f.focusChanged.length, 1);
  assert.equal(f.pluginFilters['./plugins/focus/core.js'], undefined);

  f.focusChanged[0]?.(9);
  await flush();
  assert.deepEqual(f.reloaded, []);

  f.plugin.enable();
  f.focusChanged[0]?.(10);
  await flush();
  assert.deepEqual(f.reloaded, [42]);
});

test('force registers the activation listener synchronously and queues early events', async () => {
  const f = forceFixture();
  assert.equal(typeof f.plugin.enable, 'function');
  assert.equal(f.activated.length, 1);

  f.activated[0]?.({tabId: 7, windowId: 1});
  await flush();
  assert.equal(f.storageCalls(), 0);

  f.plugin.enable();
  await flush();
  assert.equal(f.storageCalls(), 2);
});

test('force drops queued events when resolved to disabled', async () => {
  const f = forceFixture();
  f.activated[0]?.({tabId: 7, windowId: 1});
  f.plugin.disable();
  f.plugin.enable();
  await flush();
  assert.equal(f.storageCalls(), 0);
});

test('force keeps its listener registered while disabled', async () => {
  const f = forceFixture();
  f.plugin.enable();
  await flush();
  f.plugin.disable();
  assert.equal(f.activated.length, 1);

  const before = f.storageCalls();
  f.activated[0]?.({tabId: 9, windowId: 1});
  await flush();
  assert.equal(f.storageCalls(), before);

  f.plugin.enable();
  f.activated[0]?.({tabId: 10, windowId: 1});
  await flush();
  assert.equal(f.storageCalls(), before + 2);
});

test('force keep-one retains the most recent loaded tab for each listed hostname', async () => {
  const tabs = [
    {id: 1, url: 'https://x.com/home', lastAccessed: 50},
    {id: 2, url: 'https://x.com/search', lastAccessed: 10},
    {id: 3, url: 'https://x.com/messages', lastAccessed: 100, discarded: true},
    {id: 4, url: 'https://example.com/'},
    {id: 5, url: 'https://another.example/'},
    {id: 6, url: 'https://x.com/profile', lastAccessed: 20}
  ];
  const f = forceFixture({tabs, prefs: {'force.hostnames': ['x.com', 'example.com'], 'force.keep-one': true}});
  f.plugin.enable();
  f.activated[0]();
  await flush();
  assert.deepEqual(f.discarded, [6, 2]);
});

test('force keep-one counts focused and exempt tabs as the retained copy', async () => {
  const tabs = [
    {id: 1, url: 'https://x.com/home', active: true},
    {id: 2, url: 'https://x.com/search', lastAccessed: 10},
    {id: 3, url: 'https://example.com/a', autoDiscardable: false},
    {id: 4, url: 'https://example.com/b', lastAccessed: 10},
    {id: 5, url: 'https://example.org/a'},
    {id: 6, url: 'https://example.net/a'}
  ];
  const f = forceFixture({
    tabs,
    prefs: {'force.hostnames': ['x.com', 'example.com', 'example.org', 'example.net'], 'force.keep-one': true,
      'whitelist': ['example.org']},
    sessionWhitelist: ['example.net']
  });
  f.plugin.enable();
  f.activated[0]();
  await flush();
  assert.deepEqual(f.discarded, [2, 4]);
});

test('force keep-one preserves the remaining tab if the keeper closes during a sweep', async () => {
  const tabs = [
    {id: 1, url: 'https://example.com/a', lastAccessed: 50},
    {id: 2, url: 'https://example.com/b', lastAccessed: 20},
    {id: 3, url: 'https://example.com/c', lastAccessed: 10}
  ];
  const f = forceFixture({
    tabs,
    prefs: {'force.keep-one': true},
    onDiscard: () => tabs.splice(0, 1)
  });
  f.plugin.enable();
  f.activated[0]();
  await flush();
  assert.deepEqual(f.discarded, [2]);
  assert.equal(tabs.find(tab => tab.id === 3).discarded, undefined);
});

test('force keep-one reevaluates a tab that becomes active during a sweep', async () => {
  const tabs = [
    {id: 1, url: 'https://example.com/a', lastAccessed: 50},
    {id: 2, url: 'https://example.com/b', lastAccessed: 20},
    {id: 3, url: 'https://example.com/c', lastAccessed: 10}
  ];
  const f = forceFixture({
    tabs,
    prefs: {'force.keep-one': true},
    onDiscard: id => {
      if (id === 2) {
        tabs[2].active = true;
        f.activated[0]();
      }
    }
  });
  f.plugin.enable();
  f.activated[0]();
  await flush();
  assert.deepEqual(f.discarded, [2, 1]);
});

test('force without keep-one still discards an inactive match but not an exempt tab', async () => {
  const tabs = [
    {id: 1, url: 'https://example.com/'},
    {id: 2, url: 'https://example.com/a', autoDiscardable: false}
  ];
  const f = forceFixture({tabs});
  f.plugin.enable();
  f.activated[0]();
  await flush();
  assert.deepEqual(f.discarded, [1]);
});

for (const name of ['next', 'previous']) {
  test(`${name} registers the activation listener synchronously and queues early events`, async () => {
    const f = tabActivatedFixture(name);
    assert.equal(typeof f.plugin.enable, 'function');
    assert.equal(f.activated.length, 1);

    f.activated[0]?.({tabId: 7, windowId: 1});
    await flush();
    assert.deepEqual(f.gets, []);

    f.plugin.enable();
    await flush();
    assert.deepEqual(f.gets, [7]);
  });

  test(`${name} drops queued events when resolved to disabled`, async () => {
    const f = tabActivatedFixture(name);
    f.activated[0]?.({tabId: 7, windowId: 1});
    f.plugin.disable();
    f.plugin.enable();
    await flush();
    assert.deepEqual(f.gets, []);
  });

  test(`${name} keeps its listener registered while disabled`, async () => {
    const f = tabActivatedFixture(name);
    f.plugin.enable();
    await flush();
    f.plugin.disable();
    assert.equal(f.activated.length, 1);

    f.activated[0]?.({tabId: 9, windowId: 1});
    await flush();
    assert.deepEqual(f.gets, []);

    f.plugin.enable();
    f.activated[0]?.({tabId: 10, windowId: 1});
    await flush();
    assert.deepEqual(f.gets, [10]);
  });
}
