# Regression tests

Run with Node.js 18 or newer:

```sh
node --test tests/
```

- `media-inactivity.test.cjs` executes the real v3 content scripts and inactivity module in controlled browser/clock fixtures. It verifies the stop-to-discard interval and option interactions; it does not emulate native Firefox picture-in-picture. Live Firefox/Zen verification is required for that event path.
- `whitelist-match.test.cjs` executes the real v3 `match()` helper and the vendored tldjs build in a sandbox. It verifies whitelist matching (hostname and `re:` rules, #485) and the popup's conversion of hostnames to registrable domains.
- `options-save.test.cjs` runs the real v3 options page script with a mocked document. It verifies how the rule lists are stored: URLs as hostnames, hostnames that start with "http" or "ftp", and regular expression rules with commas.
- `keep-tabs-menu.test.cjs` runs the real v3 context-menu handler with mocked tab APIs. It verifies which tabs the Keep Tabs menu items change (#454).
- `discard-scope.test.cjs` runs the real v3 context-menu handler together with the real inactivity module. It verifies which tabs the discard menu items reach, also when there is no tab left to discard (#311), the difference between an omitted and an empty tab filter, and that scoped checks do not touch icons outside their scope.
- `startup-ignore.test.cjs` runs the real v3 startup plugin, inactivity module, and context-menu handler. It verifies that startup discards all eligible tabs without mutating the shared `number.IGNORE` options, and that discard menu items keep working afterwards.
- `worker-wake.test.cjs` runs the real v3 preference, startup, logging, and context-menu modules in a background script that wakes up without a startup event. It verifies that saved options are used for the log and when the context menu is rebuilt.
- `editor-frames.test.cjs` runs the real v3 `watch.js` in a frame fixture whose `document.open()` removes all listeners and replaces the root element, the way rich text editors such as TinyMCE and CKEditor 4 build their editing frame. It verifies that text typed there still protects the tab, that a new untouched document does not inherit protection, and that only a root replacement re-adds listeners.
- `trash.test.cjs` runs the real v3 trash plugin with mocked tabs and storage. It verifies that old discarded tabs are still removed next to internal pages without a URL, with timestamps stored by old versions (#352), and with the "unloaded" option in Firefox. It also checks that rejected "unloaded" queries, malformed stored keys, and invalid URL rules do not stop the check.
