const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../v3/data/options/index.js'), 'utf8');

const LISTS = ['whitelist', 'whitelist-url', 'force.hostnames', 'trash.whitelist-url'];

// returns what the options page stores when "text" is typed in every list
function save(text) {
  const elements = {};
  const element = () => ({value: '', checked: false, dataset: {}, listeners: {},
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
    closest: element,
    append() {},
    appendChild() {}
  });
  const get = id => elements[id] = elements[id] || element();
  let stored;
  const sandbox = {
    URL,
    navigator: {userAgent: ''},
    HTMLButtonElement: {prototype: {interestForElement: null}},
    window: {setTimeout() {}},
    document: {
      getElementById: get,
      querySelector: get,
      querySelectorAll: () => [],
      createElement: element,
      addEventListener() {}
    },
    chrome: {
      i18n: {getMessage: name => name},
      runtime: {sendMessage() {}},
      storage: {local: {set: values => stored = values}}
    }
  };
  vm.runInNewContext(code, sandbox);
  for (const id of LISTS) {
    get(id).value = text;
  }
  get('save').listeners.click();
  return LISTS.map(id => [...stored[id]]);
}

const check = (text, expected) => {
  for (const [i, rules] of save(text).entries()) {
    assert.deepEqual(rules, expected, LISTS[i]);
  }
};

test('lists are split by comma or newline, and URLs are stored as hostnames', () => {
  check('example.com, https://www.example.org/page\nftp://files.example/a, example.com,',
    ['example.com', 'www.example.org', 'files.example']);
});

test('hostnames that start with "http" or "ftp" can be saved', () => {
  check('httpbin.org, ftp.debian.org, http://', ['httpbin.org', 'ftp.debian.org', 'http://']);
});

test('a regular expression rule from the popup keeps its commas', () => {
  // same escaping as "whitelist-domain" + Shift in menu.mjs
  const rule = 're:^' + 'https://example.com/a,1.html'.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '$';
  check(rule + ', example.com', [rule, 'example.com']);
});
