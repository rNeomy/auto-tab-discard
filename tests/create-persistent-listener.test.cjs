const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../v3/worker/plugins/create/core.mjs'), 'utf8')
  .replace(/^import .*;$/gm, '')
  .replace(/^export default \{[\s\S]*?\};$/m, '') + '\nthis.create = {enable, disable};';

const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const tabCreated = [];
  const windowCreated = [];
  const updated = [];
  const removed = [];
  const gets = [];
  const noop = () => {};
  const event = (listeners, remove) => ({
    addListener: fn => listeners.push(fn),
    removeListener: fn => {
      const index = listeners.indexOf(fn);
      if (index !== -1) listeners.splice(index, 1);
    }
  });
  const sandbox = {
    console,
    log: noop,
    match: () => false,
    storage: () => Promise.resolve({}),
    query: () => Promise.resolve([]),
    setTimeout: () => 1,
    clearTimeout: noop,
    chrome: {
      tabs: {
        onCreated: event(tabCreated, true),
        onUpdated: event(updated, false),
        onRemoved: event(removed, false),
        get: id => {
          gets.push(id);
          return Promise.resolve({id, active: false, status: 'loading', url: ''});
        }
      },
      windows: {
        onCreated: event(windowCreated, true)
      },
      scripting: {executeScript: () => Promise.resolve([])}
    }
  };
  vm.runInContext(code, vm.createContext(sandbox));
  return {create: sandbox.create, tabCreated, windowCreated, updated, gets};
}

test('registers tab and window creation listeners synchronously', () => {
  const f = fixture();
  assert.equal(typeof f.create.enable, 'function');
  assert.equal(f.tabCreated.length, 1);
  assert.equal(f.windowCreated.length, 1);
});

test('delivers a tab created before plugin preferences resolve after enable', async () => {
  const f = fixture();
  f.tabCreated[0]?.({id: 7, active: false});
  await tick();
  assert.deepEqual(f.gets, []);

  f.create.enable();
  await tick();
  assert.deepEqual(f.gets, [7]);
  assert.equal(f.updated.length, 1);
});

test('drops queued tab events when the plugin resolves to disabled', async () => {
  const f = fixture();
  f.tabCreated[0]?.({id: 7, active: false});
  f.create.disable();
  f.create.enable();
  await tick();
  assert.deepEqual(f.gets, []);
});

test('keeps listeners registered while disabled and ignores events until enabled again', async () => {
  const f = fixture();
  f.create.enable();
  await tick();

  f.create.disable();
  assert.equal(f.tabCreated.length, 1);
  f.tabCreated[0]?.({id: 9, active: false});
  await tick();
  assert.deepEqual(f.gets, []);

  f.create.enable();
  f.tabCreated[0]?.({id: 10, active: false});
  await tick();
  assert.deepEqual(f.gets, [10]);
});
