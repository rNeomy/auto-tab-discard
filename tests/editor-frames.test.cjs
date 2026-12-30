const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const watch = fs.readFileSync(path.join(__dirname, '../v3/data/inject/watch.js'), 'utf8');

// a frame with the parts of the DOM that watch.js uses
function frame() {
  let listeners = [];
  let addCalls = 0;
  const observers = [];
  const elements = new Set();
  let root = {tagName: 'HTML'};
  const notify = () => {
    for (const {callback, target, options} of observers) {
      if (target === document && options.childList) {
        callback();
      }
    }
  };
  const document = {
    documentElement: root,
    // the browser removes all listeners and replaces the root element
    open() {
      listeners = [];
      for (const e of elements) {
        e.isConnected = false;
      }
      root = {tagName: 'HTML'};
      document.documentElement = root;
      notify();
    }
  };
  const ctx = vm.createContext({
    document,
    HTMLMediaElement: class {},
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target, options) {
        observers.push({callback: this.callback, target, options});
      }
    },
    // like in browsers, adding the same listener again has no effect
    addEventListener(type, fn, capture = false) {
      addCalls++;
      if (listeners.some(l => l.type === type && l.fn === fn && l.capture === capture) === false) {
        listeners.push({type, fn, capture});
      }
    }
  });
  vm.runInContext('this.window = this;', ctx);
  vm.runInContext(watch, ctx);

  return {
    document,
    body() {
      const b = body();
      elements.add(b);
      return b;
    },
    count: () => listeners.length,
    addCalls: () => addCalls,
    mutate: notify,
    protected: () => ctx.isReceivingFormInput,
    type(body, text) {
      body.textContent = text;
      const event = {type: 'input', isTrusted: true, target: body, composedPath: () => [body]};
      listeners.filter(l => l.type === 'input').forEach(l => l.fn(event));
    }
  };
}
const body = () => ({tagName: 'BODY', isContentEditable: true, isConnected: true, textContent: ''});

test('text in an editing frame that is built with document.open() protects the tab', () => {
  const f = frame();
  f.document.open();
  const editor = f.body();
  f.type(editor, 'unsaved comment');
  assert.equal(f.protected(), true);

  // sent or deleted
  editor.textContent = '';
  assert.equal(f.protected(), false);
});

test('document.open() keeps every listener exactly once', () => {
  const f = frame();
  const count = f.count();
  f.document.open();
  f.document.open();
  assert.equal(f.count(), count);
});

test('an untouched editing frame does not protect the tab', () => {
  const f = frame();
  f.document.open();
  assert.equal(f.protected(), false);
});

test('text from a replaced document does not protect the new one', () => {
  const f = frame();
  const editor = f.body();
  f.type(editor, 'unsaved comment');
  assert.equal(f.protected(), true);
  f.document.open();
  assert.equal(f.protected(), false);
});

test('a document mutation without a new root does not re-add listeners', () => {
  const f = frame();
  const calls = f.addCalls();
  f.mutate();
  assert.equal(f.addCalls(), calls);
});
