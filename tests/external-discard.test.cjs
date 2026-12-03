const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = fs.readFileSync(path.join(__dirname, '../v3/worker/core.mjs'), 'utf8')
  .replace(/^import .*;$/gm, '');

function fixture() {
  const tabs = [
    {id: 1, windowId: 1, index: 0, active: true, discarded: false, url: 'https://mail.example.com/', title: 'Inbox'},
    {id: 2, windowId: 1, index: 1, active: false, discarded: false, url: 'https://bank.example.com/', title: 'Bank'},
    {id: 3, windowId: 1, index: 2, active: false, discarded: false, url: 'https://news.example.com/', title: 'News'}
  ];
  const queried = [];
  const discarded = [];
  let external;
  const noop = () => {};
  const listener = {addListener: noop};
  const storage = Object.assign(() => Promise.resolve({}), {on: noop});
  const sandbox = {
    navigator: {webdriver: true},
    log: noop,
    prefs: {},
    storage,
    starters: [],
    discard: tab => discarded.push(tab.id),
    navigate: noop,
    query: q => {
      queried.push(q);
      return Promise.resolve(tabs.filter(t => Object.entries(q || {}).every(([k, v]) => t[k] === v)));
    },
    chrome: {
      runtime: {onMessageExternal: {addListener: fn => external = fn}, onMessage: listener},
      action: {setPopup: noop, setBadgeBackgroundColor: noop},
      idle: {setDetectionInterval: noop}
    }
  };
  vm.runInContext(core, vm.createContext(sandbox));
  const send = request => new Promise(resolve => {
    const async = external(request, {id: 'other@extension'}, resolve);
    if (async !== true) resolve(undefined);
  });
  return {send, queried, discarded};
}

test('positional query from another extension still discards the tab', {timeout: 2000}, async () => {
  const {send, discarded} = fixture();
  const reply = await send({method: 'discard', query: {windowId: 1, index: 1}});
  assert.deepEqual(reply, [2]);
  assert.deepEqual(discarded, [2]);
});

for (const [key, value] of [
  ['url', 'https://bank.example.com/'],
  ['title', 'Bank']
]) {
  test(`query by ${key} from another extension is rejected before tabs are queried`, {timeout: 2000}, async () => {
    const {send, queried, discarded} = fixture();
    const reply = await send({method: 'discard', query: {[key]: value}, forced: true});
    assert.equal(reply.error, 'denied');
    assert.equal(reply.message, 'query.url and query.title are not allowed in external discard requests');
    assert.deepEqual(queried, []);
    assert.deepEqual(discarded, []);
  });
}
