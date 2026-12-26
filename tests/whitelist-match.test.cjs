const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../v3', file), 'utf8');

// The UMD tldjs bundle assigns itself to window/self; expose it as
// globalThis.tldjs the same way the ES module import does in the browser
const sandbox = {console, prefs: {log: false}, load: Promise.resolve()};
sandbox.window = sandbox;
sandbox.self = sandbox;
const ctx = vm.createContext(sandbox);
vm.runInContext(read('worker/tld.min.js'), ctx);
vm.runInContext('this.tldjs = this.tldjs || window.tldjs;', ctx);

const load = (file, name) => vm.runInContext(
  read(file).replace(/^import .*$/gm, '').replace(/^export \{.*\};$/gm, '') + `\nthis.${name} = ${name};`, ctx
);
load('worker/core/tld.mjs', 'domain');
load('worker/core/utils.mjs', 'match');

test('hostname rules match their own host and subdomains only', () => {
  const m = (rule, host) => ctx.match([rule], host, 'https://' + host + '/');

  assert.equal(m('example.com', 'example.com'), true);
  assert.equal(m('example.com', 'www.example.com'), true);
  assert.equal(m('example.com', 'a.b.example.com'), true);
  assert.equal(m('EXAMPLE.com', 'WWW.example.COM'), true); // case-insensitive
  assert.equal(m(' *.example.com ', 'a.example.com'), true); // wildcard prefix and whitespace

  // sibling subdomains never match each other (#485)
  assert.equal(m('messages.google.com', 'mail.google.com'), false);
  assert.equal(m('messages.google.com', 'docs.google.com'), false);
  assert.equal(m('foo.example.com', 'bar.example.com'), false);

  // subdomains of the rule's own host do match
  assert.equal(m('messages.google.com', 'messages.google.com'), true);
  assert.equal(m('messages.google.com', 'x.messages.google.com'), true);

  // suffix look-alikes do not match
  assert.equal(m('example.com', 'notexample.com'), false);
  assert.equal(m('example.com', 'example.org'), false);

  // empty and malformed rules never match
  assert.equal(ctx.match([], 'example.com'), false);
  assert.equal(ctx.match([null], 'example.com'), false);
});

test('regular expression rules test the full URL', () => {
  const m = (rule, href) => ctx.match([rule], 'x', href);

  assert.equal(m('re:^https://messages\\.google\\.com/', 'https://messages.google.com/'), true);
  assert.equal(m('re:^https://messages\\.google\\.com/', 'https://mail.google.com/'), false);
  assert.equal(m('re:[', 'https://example.com/'), false); // invalid regexp does not throw
});

test('popup-added hostnames are stored as their registrable domain', () => {
  // mirrors the `domain(hostname) || hostname` conversion in menu.mjs
  const rule = h => ctx.domain(h) || h;

  assert.equal(rule('messages.google.com'), 'google.com');
  assert.equal(rule('www.example.co.uk'), 'example.co.uk');
  assert.equal(rule('example.com'), 'example.com');
  assert.equal(rule('foo.github.io'), 'foo.github.io'); // PSL private suffix is not widened
  assert.equal(rule('foo.blogspot.com'), 'foo.blogspot.com');
  assert.equal(rule('localhost'), 'localhost'); // fallback keeps the literal hostname
  assert.equal(rule('192.168.1.1'), '192.168.1.1');
});

test('a popup-added rule covers the whole site, a manual rule does not', () => {
  const m = (rule, host) => ctx.match([rule], host, 'https://' + host + '/');

  // added from the popup on messages.google.com -> stored as google.com
  assert.equal(m('google.com', 'messages.google.com'), true);
  assert.equal(m('google.com', 'mail.google.com'), true);
  assert.equal(m('google.com', 'example.com'), false);

  // typed by hand -> literal matching keeps sibling subdomains discardable
  assert.equal(m('messages.google.com', 'mail.google.com'), false);
});
