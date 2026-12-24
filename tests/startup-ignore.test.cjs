const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../v3/worker', file), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export .*;$/gm, '');

const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(preferences = {}) {
  // window 1 has the active tab 2 between tabs 1 and 3; window 2 has the active tab 4 and tab 5
  const tabs = [
    {id: 1, windowId: 1, index: 0, pinned: true},
    {id: 2, windowId: 1, index: 1, active: true, pinned: true},
    {id: 3, windowId: 1, index: 2, pinned: true},
    {id: 4, windowId: 2, index: 0, active: true, pinned: true},
    {id: 5, windowId: 2, index: 1, pinned: true}
  ].map(tab => ({active: false, discarded: false, highlighted: false, audible: false, status: 'complete',
    autoDiscardable: true, url: `https://${tab.id}.example/`, ...tab}));
  const discarded = [];
  const noop = () => {};
  const listener = {addListener: noop};
  let clicked;
  let checked = Promise.resolve();
  const sandbox = {
    console,
    URL,
    navigator: {userAgent: ''},
    log: noop,
    storage: defaults => Promise.resolve({...defaults, 'split-view': false, ...preferences}),
    prefs: {whitelist: [], ...preferences},
    navigate: noop,
    discard: tab => discarded.push(tab.id),
    inprogress: new Set(),
    notify: noop,
    match: (list, hostname) => list.includes(hostname),
    icon: {reset: noop, disabled: noop},
    domain: hostname => hostname,
    starters: [],
    interrupts: {
      'before-action': () => Promise.resolve(),
      'before-menu-click': () => Promise.resolve()
    },
    query: ({url, currentWindow, ...rest} = {}) => Promise.resolve(tabs.filter(tab =>
      (currentWindow === undefined || (tab.windowId === 1) === currentWindow) &&
      Object.entries(rest).every(([key, value]) => tab[key] === value))),
    chrome: {
      alarms: {create: noop, clear: noop, onAlarm: listener},
      idle: {onStateChanged: listener, queryState: async () => 'active'},
      scripting: {executeScript: async () => [{result: {ready: true, time: 0}}]},
      contextMenus: {
        ContextType: {},
        create: noop,
        removeAll: async () => {},
        update: noop,
        onClicked: {addListener: fn => clicked = fn}
      },
      storage: {
        onChanged: listener,
        local: {set: (values, done) => {
          Object.assign(preferences, values);
          done();
        }}
      },
      action: {onClicked: listener},
      commands: {onCommand: listener},
      runtime: {onMessage: listener},
      i18n: {getMessage: name => name}
    }
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(read('modes/number.mjs') + '\nthis.number = number;', context);
  // record the promise so the test can wait for the checks that are not awaited
  const {check} = context.number;
  context.number.check = (...args) => checked = check(...args);
  vm.runInContext(read('menu.mjs'), context);
  const startup = read('plugins/startup/core.mjs')
    .replace(/export default \{[\s\S]*?\};/, '') + '\nthis.observe = observe;';
  vm.runInContext(startup, context);

  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await tick();
    }
    await checked;
  };

  return {
    discarded,
    number: context.number,
    async startup() {
      await context.observe();
      await flush();
    },
    async click(menuItemId, info) {
      await clicked({menuItemId, ...info}, tabs.find(tab => tab.id === 2));
      await flush();
    }
  };
}

test('startup discards every eligible tab without changing the shared ignore options', {timeout: 2000}, async () => {
  const {startup, number, discarded} = await fixture({
    'startup-pinned': true,
    'startup-unpinned': false,
    'startup-discarding-period': 10,
    // a threshold higher than the tab count must not limit startup discarding
    'number': 10
  });
  assert.equal(number.IGNORE.number, 0);
  assert.equal(Object.isFrozen(number.IGNORE), true);
  await startup();
  assert.deepEqual(discarded, [1, 3, 5]);
  assert.equal(number.IGNORE.number, 0);
});

test('discard menu items still reach their tabs after a startup run', {timeout: 2000}, async () => {
  const {startup, click, discarded} = await fixture({
    'startup-pinned': true,
    'startup-unpinned': false,
    'startup-discarding-period': 10,
    'number': 10
  });
  await startup();
  assert.deepEqual(discarded, [1, 3, 5]);
  discarded.length = 0;
  await click('discard-rights');
  assert.deepEqual(discarded, [3]);
});
