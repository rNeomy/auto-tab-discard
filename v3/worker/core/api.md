# Auto Tab Discard extension API

This document is the public contract for other extensions that want to control
or review Auto Tab Discard. It does not describe private messages used by Auto
Tab Discard's own pages.

The API can:

- pause and resume automatic discarding;
- request one immediate discard evaluation;
- review automatic discard rounds and individual candidates before they are
  discarded;
- optionally review discards started by the user;
- use the existing query-based direct discard command.

It cannot prevent the browser from unloading tabs independently of Auto Tab
Discard.

## Setup

1. Install Auto Tab Discard and the other extension.
2. Open Auto Tab Discard's options page.
3. Under **Extension API access**, enter the other extension's ID and add it.
4. Choose the actions the ID may perform.

The browser supplies the calling extension's ID to Auto Tab Discard. A message
cannot claim a different identity.

Permissions are independent. New entries start with all permissions enabled
except **Review discards I start myself** and **Run outside configured
eligibility rules**, which are disabled.

| Permission | Default | Allows |
|---|---:|---|
| Pause or resume automatic discarding | on | `automatic.disable`, `automatic.enable` |
| Request a one-time discard run | on | `run.once`, `run.get` |
| Request runs outside the configured discard rules | off | `bypass: ["eligibility"]` in `run.once` |
| Review automatic and requested discards | on | Automatic round and candidate guards |
| Review discards I start myself | off | Candidate guards for popup, menu, keyboard, and legacy external discard requests |
| Discard selected tabs directly | on | The query-based `discard` method |

Removing an ID or unchecking a permission takes effect immediately. Pending
questions from that extension are cancelled and count as refusals. Active
registrations and pauses belonging to a removed permission are removed.

No browser permission is required to send extension-to-extension messages.

## Transport

Other extensions call Auto Tab Discard with `chrome.runtime.sendMessage`:

```js
const reply = await chrome.runtime.sendMessage(autoTabDiscardId, {
  api: 'auto-tab-discard',
  version: 1,
  id: 'request-1',
  method: 'hello',
  params: {}
});
```

`api` and `id` are conventional. `version` is checked when present and must be
`1`. `params` defaults to an empty object.

A successful response is:

```js
{ok: true, result: {}}
```

A refused request is:

```js
{
  ok: false,
  error: {
    code: 'denied',
    message: 'This extension is not allowed to request discard runs'
  }
}
```

Some errors include additional fields, such as `retryAfter` in milliseconds
for `rate_limited`. Stable error codes are:

- `denied` — missing permission or refused by the user's grant table;
- `invalid` — malformed parameters or unsupported option;
- `unknown_method` — the method is not implemented by this version;
- `version` — unsupported protocol version;
- `not_found` — the caller does not own that run or registration;
- `rate_limited` — the run cooldown is still active;
- `busy` — another run is evaluating;
- `failed` — unexpected internal failure.

The query-based `discard` method keeps its older response format described
below.

### `hello`

Verifies that Auto Tab Discard is installed, reports its API version, lists the
methods implemented by this build, and returns the calling extension's current
grants. It requires no permission.

```js
const result = await call('hello');
// {
//   protocol: 1,
//   appVersion: '0.7.8',
//   methods: ['hello', 'automatic.status', ...],
//   grants: {control: true, run: true, bypass: false, review: true, manual: false, direct: true}
// }
```

`grants` describes the caller only. An unlisted caller receives all false
values from `hello` and a `denied` error from the methods themselves.

## Lifecycle

Grants and external pauses are stored in local extension storage. An external
pause remains in effect across browser restarts until the extension releases
it, the user chooses **Resume automatic discarding**, or the grant is removed.

Guard registrations, rate-limit timestamps, and run records are kept in
session storage. They survive ordinary background-worker suspension but are
removed by a browser restart. After a restart a reviewing extension must
register again.

A guard is called once per applicable round or operation. Registrations are
not persistent rules. An extension that wants the same rule every time answers
the same way each time.

If the background worker stops while a guard question is open, the question is
not replayed. It remains a refusal for that attempt. No tab is discarded
without an explicit answer from every applicable guard.

When no extension IDs are authorized, Auto Tab Discard keeps its ordinary discard path. The API does not add per-round queries, candidate copies, timers, or tab-event listeners. Authorized but unused permissions likewise add no recurring work; a pause, a registered guard, or a requested run is what activates the corresponding work.

## Automatic pauses

### `automatic.status`

Returns the current pause state. The caller needs either the `control` or
`run` permission.

```js
const result = await call('automatic.status');
// {
//   pausedByUser: false,
//   pausedByYou: false,
//   pausedByOthers: false,
//   automaticPaused: false,
//   runInProgress: false
// }
```

`pausedByUser` reflects Auto Tab Discard's own global pause. `automaticPaused`
is true when the user or any extension has a pause.

### `automatic.disable`

Adds the calling extension's pause. It requires the `control` permission and is
idempotent.

```js
await call('automatic.disable');
// {ok: true, result: {paused: true}}
```

### `automatic.enable`

Releases only the calling extension's pause. It cannot clear the user's pause
or another extension's pause.

```js
await call('automatic.enable');
// {ok: true, result: {pausedByYou: false, automaticPaused: false}}
```

The effective state is controlled by every active pause. The user's existing
pause remains owned by Auto Tab Discard and is never overwritten.

## Requesting a discard run

### `run.once`

Requests one normal evaluation of the current rules. It requires the `run`
permission.

```js
const {runId} = (await call('run.once', {
  maxTabs: 2,
  restrictions: ['skip-pinned', 'skip-audible', 'skip-incognito', 'protect-forms']
}, 'run-request-1')).result;
```

Parameters:

- `maxTabs` — optional positive integer upper bound. It can only reduce the
  result below the user's configured maximum. It never increases the number of
  tabs considered eligible.
- `restrictions` — optional list of extra restrictions:
  - `skip-pinned`
  - `skip-audible`
  - `skip-incognito`
  - `protect-forms`
- `bypass` — optional list containing `eligibility`. Requires the separate
  bypass permission.

`run.once` does not accept a tab query, tab IDs, a mode, or overrides for the
user's minimum tab count or other discard conditions. Auto Tab Discard selects
the candidates. The run uses the normal evaluator and never uses the immediate
memory-size discard shortcut.

A run bypasses automatic pause state: pausing automatic discarding and then
requesting one run is the intended combination. It does not enable automatic
discarding or install a timer. The caller can inspect `automatic.status` and
decline to request a run while the user has paused if it wants to preserve that
choice.

A successful request returns before evaluation finishes:

```js
{ok: true, result: {runId: '...', state: 'running'}}
```

Requests are limited to one accepted run per extension per 60 seconds. Only one
run may evaluate at a time. A concurrent request returns `busy`; it is not
queued. The same request `id` from the same extension returns its existing run
instead of starting another one.

### Eligibility bypass

`bypass: ["eligibility"]` requires the **Run outside configured eligibility
rules** permission. It may ignore the inactivity period, whitelist, pinned,
audio, form, media, minimum-tab-count, and similar configured eligibility
checks.

It does not bypass:

- the requirement that the tab exists, is inactive, is not already discarded,
  and is discardable by the browser;
- the caller's own `restrictions`;
- any guard decision;
- rechecking that the approved tab snapshot is still current.

Most importantly, bypassing user rules never bypasses another extension's round
or candidate guard. A caller must remove its own guard rather than use bypass
to ignore it.

### `run.get`

Returns the state and summary counts for a run owned by the caller.

```js
const result = await call('run.get', {runId});
// {
//   runId,
//   state: 'completed',
//   summary: {considered: 3, discarded: 2, declined: 1, skipped: 0}
// }
```

States are `running`, `completed`, `failed`, and `interrupted`. The summary
contains counts only, not tab URLs or titles. It is retained for five minutes
after completion. Only the extension that requested the run can read it.

`considered` counts candidates reaching the commit step after caller
restrictions. `discarded` counts tabs submitted to the browser's discard
operation. `declined` counts tabs withheld by guards. `skipped` counts tabs
that disappeared, became ineligible, or could not be committed.

## Review guards

A guard lets another extension answer before discarding. All review is
fail-closed.

### `guard.register`

```js
const {guardId} = (await call('guard.register', {
  classes: ['automatic'],
  round: true,
  // omit tabIds to cover all current and future tabs
  // tabIds: [12, 18] for a tab-specific guard
})).result;
```

Fields:

- `classes` — `automatic`, `manual`, or both. Defaults to `automatic`.
  - `automatic` requires the **Review automatic and requested discards**
    permission. It covers scheduled checks, requested runs, startup, and
    automatic plugin actions.
  - `manual` requires **Review discards I start myself**. It covers popup,
    menu, and keyboard operations initiated by the user, plus requests made
    through the legacy query-based `discard` command.
- `tabIds` — optional non-empty array of specific tab IDs. Omit it to review
  all tabs, including tabs opened later. Tab-specific registrations stop
  matching when the tab closes.
- `round` — when true, also receives the whole-round question before
  evaluation. Requires the automatic review permission, no `tabIds`, and the
  automatic class.

The returned `guardId` belongs to the calling extension. A registration can
contain both classes but only the classes permitted when registration is made
remain active if permissions later change.

`guard.unregister` with `{guardId}` removes one registration. Removing a guard
does not affect other extensions or other registrations from the same
extension.

### Round question

Before an automatic round is evaluated, each applicable `round: true` guard
receives:

```js
{
  api: 'auto-tab-discard',
  version: 1,
  id: 'call-id',
  method: 'guard.round',
  params: {
    guardId: '...',
    roundId: '...',
    trigger: 'schedule', // schedule, requested, startup, or automatic
    tabIds: [1, 4, 7],
    deadline: 1700000000000
  }
}
```

`tabIds` contains all live tabs considered for the round, without URLs or
titles. The extension replies directly to the message:

```js
{ok: true, result: {allow: true}}
```

Every applicable round guard must explicitly return `allow: true`. A false
answer, timeout, failed delivery, or malformed reply cancels the entire round
before candidate evaluation. The answer applies only to that round.

A round question is not asked for a manual user action or a legacy external
discard request. Candidate review under the manual class still applies when a
manual reviewer covers the affected tab.

### Candidate question

Immediately before committing a batch, each applicable guard receives:

```js
{
  api: 'auto-tab-discard',
  version: 1,
  id: 'call-id',
  method: 'guard.candidates',
  params: {
    guardId: '...',
    operationId: '...',
    class: 'automatic', // automatic or manual
    trigger: 'automatic', // schedule, requested, startup, popup, menu, command, external, automatic
    deadline: 1700000000000,
    candidates: [{
      id: 18,
      windowId: 1,
      url: 'https://example.com/',
      title: 'Example',
      pinned: false,
      audible: false,
      incognito: false
    }]
  }
}
```

The reply names only tabs that must be withheld:

```js
{ok: true, result: {deny: [18]}}
```

Rules:

- An explicit empty `deny` array allows every tab offered to that guard.
- A listed ID withholds that tab.
- A timeout, failed delivery, missing `deny` array, or invalid reply withholds
  every candidate offered to that guard.
- Answers from all applicable guards are combined. A tab is discarded only when
  no guard denied it.
- A denial applies only to that proposed batch. The guard remains registered;
  the next attempt asks again.
- A guard with `tabIds` only receives and can affect matching candidates.
- ATD rechecks that each approved tab still exists, is inactive, is not
  discarded, is browser-discardable, and has not navigated before committing
  it.

The candidate payload includes URLs and titles only for the tabs offered to
that guard. Extensions authorized to review automatic discards can review
automatic, requested, and startup discards. Extensions authorized only for
manual reviews cannot inspect or delay those automatic operations. Legacy
external discard requests use the manual class and are visible only to manual
reviewers.

A manual operation over several tabs is one batch. Guards may withhold some
tabs while the rest proceed.

## Legacy direct discard

The existing query-based `discard` command is still supported for
compatibility. It is treated as a **manual discard request**, as if the user
had asked Auto Tab Discard to discard those tabs.

```js
const ids = await chrome.runtime.sendMessage(autoTabDiscardId, {
  method: 'discard',
  query: {windowId: 1, index: 2},
  forced: false
});
```

Authorization and behavior:

- An extension may use it through the **Discard selected tabs directly**
  grant or through the older `external-discard` / `external-allow` settings.
  These are additive: an extension allowed by the old allow-list remains
  allowed even if its newer direct-discard checkbox is unchecked.
- `query` uses browser tab-query fields. Omitting `query` means all tabs.
  `url` and `title` are rejected because they could disclose which tabs
  matched.
- `forced` defaults to false. Without it, only loaded, inactive HTTP, HTTPS, or
  FTP tabs are considered. With it, the query is passed through without that
  prefilter, as before.
- The response is an array of all matched tab IDs, even if the browser ignores
  an active or already-discarded ID, or a reviewer withholds it. Invalid or
  denied requests return `{error, message}`.
- Automatic pauses do not block this explicit request.
- Automatic round and candidate guards never see it. If a manual reviewer
  covers a tab, the reviewer receives a candidate question with
  `class: "manual"` and `trigger: "external"`, and may withhold that tab.
- When no applicable manual reviewer is registered, the command uses the
  original physical discard path without added restrictions or revalidation.

Manual review is off by default, so existing installations without a manual
reviewer keep the old command's behavior. A manual reviewer can withhold tabs
from it exactly as it can withhold tabs from a popup or menu discard.

## Notifications

When a candidate guard withholds a tab, the tab's action title reports the
extension ID responsible, for example:

> Not discarded: blocked by extension companion@example

While answers are pending the title says that Auto Tab Discard is waiting for
the extension. A later eligibility update replaces that status when a newer
reason exists, such as a whitelist entry or an active form. A refusal affects
only the current attempt and does not permanently mark the tab.

A round-level refusal happens before candidates are selected, so no per-tab
title is changed.

## Example: memory-pressure companion

An extension that wants to request checks only under memory pressure can:

1. Have the user authorize its ID with the default permissions.
2. Call `automatic.disable` at startup so the timer does not discard tabs
   between pressure signals.
3. Send nothing at normal pressure.
4. On warning pressure call:

   ```js
   await call('run.once', {
     maxTabs: 1,
     restrictions: ['skip-pinned', 'skip-audible', 'skip-incognito', 'protect-forms']
   }, 'pressure-' + signalId);
   ```

5. On critical pressure use `maxTabs: 2` with the same restrictions.
6. Handle `rate_limited` by waiting `retryAfter`; warning and critical signals
   share the one-minute limit.
7. Use `run.get` if it needs to know whether the evaluation completed.

Alternatively, instead of pausing the timer, it can register a `round` guard
and allow only rounds that occur during pressure, and/or register a candidate
guard to withhold individual tabs.

## Versioning

Protocol version 1 methods and fields are stable. Additions will be optional
fields or new methods; existing methods will not silently change their default
security behavior. The query-based `discard` method is retained for
compatibility but new integrations should use the versioned methods.
