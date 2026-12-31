const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../v3/worker/plugins/trash/core.mjs'), 'utf8')
  .replace(/^import .*;$/gm, '')
  .replace(/^export default \{[\s\S]*?\};$/m, '');

const HOUR = 60 * 60 * 1000;

function fixture(tabs, preferences, {rejectUnloaded = false} = {}) {
  const removed = [];
  let now = 1e12;
  let alarm;
  const sandbox = {
    URL,
    Date: {now: () => now},
    log: () => {},
    storage: defaults => Promise.resolve(structuredClone({...defaults, ...preferences})),
    query: async options => {
      if (options.status === 'unloaded' && rejectUnloaded) {
        throw Error('Invalid enumeration value "unloaded"');
      }
      return tabs.filter(tab => Object.entries(options).every(([key, value]) => tab[key] === value));
    },
    chrome: {
      alarms: {onAlarm: {addListener: fn => alarm = fn}},
      storage: {local: {set: values => Object.assign(preferences, values)}},
      tabs: {remove: id => removed.push(id)}
    }
  };
  vm.runInContext(code, vm.createContext(sandbox));
  return {
    removed,
    async check(hours) {
      now += hours * HOUR;
      alarm({name: 'trash.check'});
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

const old = {id: 1, url: 'https://www.example.com/', discarded: true};

test('a discarded tab is removed when its period is over', async () => {
  const {check, removed} = fixture([old], {'trash.period': 24, 'trash.unloaded': false});
  await check(0);
  await check(23);
  assert.deepEqual(removed, []);
  await check(2);
  assert.deepEqual(removed, [1]);
});

test('an internal page does not stop the check when there are URL rules', async () => {
  // no "tabs" permission; the browser does not report the URL of internal pages
  const {check, removed} = fixture([{id: 2, discarded: true}, old], {
    'trash.unloaded': false,
    'trash.whitelist-url': ['example.com@2h']
  });
  await check(0);
  await check(3);
  assert.deepEqual(removed, [1]);
});

test('timestamps stored by old versions do not stop the check', async () => {
  const {check, removed} = fixture([old], {
    'trash.period': 24,
    'trash.unloaded': false,
    'trash.keys': {[old.url]: 9e11}
  });
  await check(0);
  assert.deepEqual(removed, [], 'the period starts again');
  await check(25);
  assert.deepEqual(removed, [1]);
});

test('malformed array entries do not stop the check', async () => {
  const {check, removed} = fixture([old], {
    'trash.period': 24,
    'trash.unloaded': false,
    'trash.keys': {[old.url]: [9e11]}
  });
  await check(0);
  assert.deepEqual(removed, [], 'the period starts again');
  await check(25);
  assert.deepEqual(removed, [1]);
});

test('an invalid URL rule does not stop the check', async () => {
  const {check, removed} = fixture([old], {
    'trash.period': 24,
    'trash.unloaded': false,
    'trash.whitelist-url': ['re:[', 'example.com@2h']
  });
  await check(0);
  await check(3);
  assert.deepEqual(removed, [1]);
});

test('unloaded tabs are removed when the browser accepts the status filter', async () => {
  const unloaded = {id: 3, url: 'https://unloaded.example/', discarded: false, status: 'unloaded'};
  const {check, removed} = fixture([old, unloaded], {'trash.period': 24, 'trash.unloaded': true});
  await check(0);
  await check(25);
  assert.deepEqual(removed, [1, 3]);
});

test('a rejected unloaded query does not stop the check', async () => {
  const unloaded = {id: 3, url: 'https://unloaded.example/', discarded: false, status: 'unloaded'};
  const {check, removed} = fixture([old, unloaded], {'trash.period': 24, 'trash.unloaded': true}, {
    rejectUnloaded: true
  });
  await check(0);
  await check(25);
  assert.deepEqual(removed, [1]);
});
