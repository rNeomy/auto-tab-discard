const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../v3/worker/menu.mjs'), 'utf8')
  .replace(/^import .*;$/gm, '');

// count 2: an active+highlighted tab and an unselected tab; count 3 adds a selected background tab
function fixture(count = 2) {
  const tabs = [
    {id: 1, active: true, highlighted: true, url: 'https://a.example/'},
    {id: 2, active: false, highlighted: false, url: 'https://b.example/'},
    {id: 3, active: false, highlighted: true, url: 'https://c.example/'}
  ].slice(0, count);
  const updates = [];
  const checked = [];
  const reset = [];
  const noop = () => {};
  const listener = {addListener: noop};
  let clicked;
  const sandbox = {
    console,
    navigator: {userAgent: ''},
    number: {check: tabs => checked.push([...tabs].map(tab => tab.id))},
    storage: defaults => Promise.resolve({...defaults}),
    prefs: {},
    navigate: noop,
    discard: noop,
    inprogress: new Set(),
    notify: noop,
    match: () => false,
    icon: {reset: tab => reset.push(tab.id)},
    domain: hostname => hostname,
    starters: [],
    interrupts: {
      'before-action': () => Promise.resolve(),
      'before-menu-click': () => Promise.resolve()
    },
    query: query => Promise.resolve(
      tabs.filter(t => query.highlighted === undefined || t.highlighted === query.highlighted)
    ),
    chrome: {
      contextMenus: {
        ContextType: {},
        create: noop,
        removeAll: async () => {},
        update: noop,
        onClicked: {addListener: fn => clicked = fn}
      },
      storage: {onChanged: listener},
      action: {onClicked: listener},
      commands: {onCommand: listener},
      runtime: {onMessage: listener},
      i18n: {getMessage: name => name},
      tabs: {update: async (id, props) => {
        updates.push([id, props.autoDiscardable]);
      }}
    }
  };
  vm.runInContext(source, vm.createContext(sandbox));
  return {clicked, tabs, updates, checked, reset};
}

test('right-clicking an unselected tab keeps that tab, not the active one', {timeout: 2000}, async () => {
  const {clicked, tabs, updates, checked} = fixture();
  await clicked({menuItemId: 'auto-discardable'}, tabs[1]);
  assert.deepEqual(updates, [[2, false]]);
  assert.deepEqual(checked, [[2]]);
});

test('right-clicking a selected tab keeps every selected tab', {timeout: 2000}, async () => {
  const {clicked, tabs, updates, checked} = fixture(3);
  await clicked({menuItemId: 'auto-discardable'}, tabs[0]);
  assert.deepEqual(updates, [[1, false], [3, false]]);
  assert.deepEqual(checked, [[1, 3]]);
});

test('popup call without a tab keeps the selected tabs', {timeout: 2000}, async () => {
  const {clicked, updates} = fixture();
  await clicked({menuItemId: 'auto-discardable'}, {});
  assert.deepEqual(updates, [[1, false]]);
});

test('allow on an unselected tab resets only that tab', {timeout: 2000}, async () => {
  const {clicked, tabs, updates, reset} = fixture();
  await clicked({menuItemId: 'allow-discardable'}, tabs[1]);
  assert.deepEqual(updates, [[2, true]]);
  assert.deepEqual(reset, [2]);
});
