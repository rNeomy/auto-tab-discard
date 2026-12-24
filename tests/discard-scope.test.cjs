const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../v3/worker', file), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export .*;$/gm, '');

// window 1 has the active tab 2 between tabs 1 and 3; window 2 has the active tab 4 and tab 5
function fixture(changes = {}, preferences = {}) {
  const tabs = [
    {id: 1, windowId: 1, index: 0},
    {id: 2, windowId: 1, index: 1, active: true},
    {id: 3, windowId: 1, index: 2},
    {id: 4, windowId: 2, index: 0, active: true},
    {id: 5, windowId: 2, index: 1}
  ].map(tab => ({active: false, discarded: false, highlighted: false, audible: false, status: 'complete',
    autoDiscardable: true, url: `https://${tab.id}.example/`, ...tab, ...changes[tab.id]}));
  const discarded = [];
  const reset = [];
  const disabled = [];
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
    prefs: {whitelist: []},
    navigate: noop,
    discard: tab => discarded.push(tab.id),
    inprogress: new Set(),
    notify: noop,
    match: (list, hostname) => list.includes(hostname),
    icon: {reset: tab => reset.push(tab.id), disabled: tab => disabled.push(tab.id)},
    domain: hostname => hostname,
    starters: [],
    interrupts: {
      'before-action': () => Promise.resolve(),
      'before-menu-click': () => Promise.resolve()
    },
    // the menu is used in window 1
    query: ({url, currentWindow, ...rest} = {}) => Promise.resolve(tabs.filter(tab =>
      (currentWindow === undefined || (tab.windowId === 1) === currentWindow) &&
      Object.entries(rest).every(([key, value]) => tab[key] === value))),
    chrome: {
      alarms: {create: noop, clear: noop, onAlarm: listener},
      idle: {onStateChanged: listener},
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
  // the menu does not wait for the check, the test has to
  const {check} = context.number;
  context.number.check = (...args) => checked = check(...args);
  vm.runInContext(read('menu.mjs'), context);

  return {
    discarded,
    reset,
    disabled,
    number: context.number,
    async click(menuItemId, info) {
      await clicked({menuItemId, ...info}, tabs.find(tab => tab.id === 2));
      await new Promise(resolve => setImmediate(resolve));
      await checked;
    },
    async check(filterTabsFrom, ops) {
      await context.number.check(filterTabsFrom, ops);
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

const gone = {discarded: true};

test('discard items only reach the tabs they name', {timeout: 2000}, async () => {
  for (const [item, expected] of [
    ['discard-rights', [3]], ['discard-lefts', [1]], ['discard-window', [1, 3]],
    ['discard-other-windows', [5]], ['discard-tabs', [1, 3, 5]]
  ]) {
    const {click, discarded} = fixture();
    await click(item);
    assert.deepEqual(discarded, expected, item);
  }
});

test('discard items with no tab to discard leave the other tabs alone', {timeout: 2000}, async () => {
  for (const [item, changes] of [
    ['discard-rights', {3: gone}], ['discard-lefts', {1: gone}], ['discard-window', {1: gone, 3: gone}],
    ['discard-other-windows', {5: gone}]
  ]) {
    const {click, discarded} = fixture(changes);
    await click(item);
    assert.deepEqual(discarded, [], item);
  }
});

test('taking a site off the whitelist resets the icon of its tab', {timeout: 2000}, async () => {
  const {click, reset} = fixture({}, {whitelist: ['2.example']});
  await click('whitelist-domain', {checked: false});
  assert.ok(reset.includes(2));
});

test('no tab filter checks every inactive tab, an empty filter checks none', {timeout: 2000}, async () => {
  const unscoped = fixture();
  await unscoped.check(undefined, {...unscoped.number.IGNORE});
  assert.deepEqual(unscoped.discarded, [1, 3, 5]);

  const empty = fixture();
  await empty.check([], {...empty.number.IGNORE});
  assert.deepEqual(empty.discarded, []);
});

test('a scoped check does not touch the icon of tabs outside its scope', {timeout: 2000}, async () => {
  const {click, discarded, disabled} = fixture({}, {whitelist: ['1.example']});
  await click('discard-rights');
  assert.deepEqual(discarded, [3]);
  assert.ok(disabled.includes(1) === false, 'whitelisted tab outside the scope was disabled');
});
