const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../v3/worker', file), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export \{[^}]*\};$/gm, '');

// wait for an async condition instead of a fixed timeout so the tests do not
// depend on how busy the machine is when the whole suite runs in parallel
const waitFor = async (check, timeout = 1000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) {
      throw new Error('timed out waiting for condition');
    }
    await new Promise(resolve => setTimeout(resolve, 1));
  }
};

// loads the background script. No startup event is fired unless asked for,
// like when the browser wakes up a suspended background script
async function wake(stored, startup = false) {
  const menus = {};
  const logs = [];
  const changed = [];
  const started = [];
  const noop = () => {};
  const listener = {addListener: noop};
  const get = (defaults, callback) => setTimeout(() => callback(Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => [key, key in stored ? stored[key] : value])
  )));
  const sandbox = {
    console: {...console, log: (time, ...args) => logs.push(args.join(' '))},
    navigator: {userAgent: ''},
    setTimeout,
    chrome: {
      storage: {
        managed: {get: (defaults, callback) => setTimeout(() => callback(defaults))},
        local: {get},
        session: {get},
        onChanged: {addListener: fn => changed.push(fn)}
      },
      runtime: {
        onStartup: {addListener: fn => started.push(fn)},
        onInstalled: listener,
        onMessage: listener
      },
      contextMenus: {
        ContextType: {TAB: 'tab', LINK: 'link'},
        create: ({id, contexts, visible}) => menus[id] = {contexts: [...contexts], visible},
        removeAll: async () => {},
        update: noop,
        onClicked: listener
      },
      i18n: {getMessage: id => id},
      action: {onClicked: listener},
      commands: {onCommand: listener}
    }
  };
  vm.createContext(sandbox);
  for (const file of ['core/prefs.mjs', 'core/utils.mjs', 'core/startup.mjs', 'menu.mjs']) {
    vm.runInContext(read(file), sandbox);
  }
  if (startup) {
    started.forEach(fn => fn());
  }

  return {
    menus,
    logs,
    log: (...args) => vm.runInContext('log', sandbox)(...args),
    load: () => vm.runInContext('load', sandbox),
    // the user changes an option on the options page
    async save(ps) {
      Object.assign(stored, ps);
      const changes = Object.fromEntries(Object.entries(ps).map(([key, newValue]) => [key, {newValue}]));
      changed.forEach(fn => fn(changes));
    }
  };
}

test('rebuilding the menu after a wake-up keeps the items that are turned off', async () => {
  const worker = await wake({'link.context': false, 'tab.context': false});
  await worker.save({'page.context': true});
  await waitFor(() => worker.menus['open-tab-then-discard']);

  assert.equal(worker.menus['open-tab-then-discard'].visible, false);
  assert.deepEqual(worker.menus['discard-tab'].contexts, ['action', 'page']);
});

test('the menu uses the stored options on browser startup', async () => {
  const worker = await wake({'link.context': false, 'page.context': true}, true);
  await waitFor(() => worker.menus['open-tab-then-discard']);

  assert.equal(worker.menus['open-tab-then-discard'].visible, false);
  assert.deepEqual(worker.menus['discard-tab'].contexts, ['action', 'tab', 'page']);
});

test('logging stays on after a wake-up', async () => {
  const worker = await wake({'log': true});
  // log from the wake-up event itself, before the saved options are loaded
  worker.log('number.check is called');
  await worker.load();

  assert.deepEqual(worker.logs, ['number.check is called']);
});

test('logging is off by default', async () => {
  const worker = await wake({});
  worker.log('number.check is called');
  await worker.load();

  assert.deepEqual(worker.logs, []);
});
