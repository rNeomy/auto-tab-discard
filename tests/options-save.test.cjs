const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../v3/data/options/index.js'), 'utf8');

// load the real popup rule builder to check the options page's round-trip
const utilsCode = fs.readFileSync(path.join(__dirname, '../v3/worker/core/utils.mjs'), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace(/^export \{.*\};$/gm, '') + '\nthis.regexRule = regexRule;';
const utilsCtx = vm.createContext({console, prefs: {log: false}, load: Promise.resolve()});
vm.runInContext(utilsCode, utilsCtx);
const {regexRule} = utilsCtx;

const LISTS = ['whitelist', 'whitelist-url', 'force.hostnames', 'trash.whitelist-url'];

// returns what the options page stores when "text" is typed in every list
function save(text, options = {}) {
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
  for (const [id, value] of Object.entries(options)) {
    if (id === 'pinned') {
      get(id).checked = value;
    }
    else {
      get(id).value = value;
    }
  }
  get('save').listeners.click();
  return stored;
}

const check = (text, expected) => {
  const stored = save(text);
  for (const id of LISTS) {
    assert.deepEqual([...stored[id]], expected, id);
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
  const rule = regexRule('https://example.com/a,1.html');
  check(rule + ', example.com', [rule, 'example.com']);
});

test('an escaped backslash before a comma still ends the rule', () => {
  const rule = String.raw`re:^foo\\`;
  check(rule + ', example.com', [rule, 'example.com']);
});

test('three backslashes before a comma keep it inside the rule', () => {
  const rule = String.raw`re:a\\\,b`;
  check(rule + ', example.com', [rule, 'example.com']);
});

test('other options are saved together with the rule lists', () => {
  const stored = save('httpbin.org', {period: '5', pinned: true});
  assert.equal(stored.period, 5 * 60);
  assert.equal(stored.pinned, true);
});
