/*
  Public extension API.

  This file owns the protocol, authorization, persistent pauses, guard
  registrations, one-time runs, and the tab statuses caused by guards.
  Other worker modules only provide a few ports and call the round/commit
  hooks below. Nothing in this file runs on a discard path while there are
  no authorized extension IDs.
*/

const PROTOCOL = 1;
const API_NAME = 'auto-tab-discard';
const GRANTS = ['control', 'run', 'bypass', 'review', 'manual', 'direct'];
const DEFAULT_GRANTS = {
  control: true,
  run: true,
  bypass: false,
  review: true,
  manual: false,
  direct: true
};
const RESTRICTIONS = ['skip-pinned', 'skip-audible', 'skip-incognito', 'protect-forms'];
const RUN_COOLDOWN = 60 * 1000;
const RUN_RETENTION = 5 * 60 * 1000;
const GUARD_TIMEOUT = 3000;
const LOCAL_KEY = 'api.grants';
const PAUSES_KEY = 'api.pauses';
const SESSION_KEY = 'api.session';

const ports = {
  check: null,
  perform: null,
  refresh: null,
  refreshTab: null
};

let loaded = false;
let grants = [];
let pauses = new Set();
let guards = [];
let rate = {};
let runs = {};
let activeRunId = null;
const runContexts = new Map();
const statuses = new Map();
const pending = new Map();
let mutation = Promise.resolve();
let ready = Promise.resolve();

const randomId = () => {
  try {
    return crypto.randomUUID();
  }
  catch (e) {
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }
};

const cloneGrants = source => {
  const result = {};
  for (const name of GRANTS) {
    result[name] = source && source[name] === true;
  }
  return result;
};

const normalizeGrant = entry => {
  if (!entry || typeof entry.id !== 'string') {
    return null;
  }
  const id = entry.id.trim();
  if (!id) {
    return null;
  }
  const requested = entry.grants || {};
  const result = {};
  for (const name of GRANTS) {
    result[name] = Object.hasOwn(requested, name) ? requested[name] === true : DEFAULT_GRANTS[name];
  }
  return {id, grants: result};
};

const normalizeGrants = entries => {
  const unique = new Map();
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const item = normalizeGrant(entry);
      if (item) {
        unique.set(item.id, item);
      }
    }
  }
  return [...unique.values()];
};

const writeSession = () => chrome.storage.session.set({
  [SESSION_KEY]: {
    guards,
    rate,
    runs: Object.fromEntries(Object.entries(runs).map(([id, run]) => {
      const {context, ...saved} = run;
      return [id, saved];
    }))
  }
}).catch(() => {});

const writeGrants = () => chrome.storage.local.set({
  [LOCAL_KEY]: normalizeGrants(grants)
});

const writePauses = () => chrome.storage.local.set({
  [PAUSES_KEY]: [...pauses]
});

const serial = operation => {
  const next = mutation.then(operation, operation);
  mutation = next.catch(() => {});
  return next;
};

const extensionGrant = (id, name) => {
  const item = grants.find(entry => entry.id === id);
  return Boolean(item && item.grants[name]);
};

const hasGrant = (id, names) => names.some(name => extensionGrant(id, name));

/**
 * True when configured extensions exist, or while their configuration is
 * still being read. Once the read finds no extensions this is permanently
 * false for this worker and every hook in the worker takes its old path.
 */
const active = () => {
  if (!loaded) {
    return true;
  }
  return grants.length > 0;
};

const externalPaused = () => {
  if (!loaded) {
    return true;
  }
  return pauses.size > 0;
};

const notifyTab = tabId => {
  if (ports.refreshTab) {
    ports.refreshTab(tabId);
    return;
  }
  try {
    const status = statusDisplay(tabId);
    if (status) {
      chrome.action.setTitle({tabId, title: status.title});
    }
  }
  catch (e) {
    // The tab may already be gone.
  }
};

const clearTabStatus = tabId => {
  statuses.delete(tabId);
};

const statusDisplay = tabId => {
  const status = statuses.get(tabId);
  if (!status || status.ids.length === 0) {
    return null;
  }
  const ids = [...new Set(status.ids)].join(', ');
  const key = status.kind === 'waiting' ? 'api_status_waiting' : 'api_status_blocked';
  const fallback = status.kind === 'waiting' ?
    `Waiting for extension ${ids} before discarding` :
    `Not discarded: blocked by extension ${ids}`;
  let title = fallback;
  try {
    title = chrome.i18n.getMessage(key, [ids]) || fallback;
  }
  catch (e) {}
  return {
    title,
    disabled: status.kind === 'blocked' ? true : undefined
  };
};

const setStatus = (tabId, kind, ids) => {
  if (!kind || !ids || ids.length === 0) {
    if (statuses.delete(tabId)) {
      notifyTab(tabId);
    }
    return;
  }
  const previous = statuses.get(tabId);
  const next = {kind, ids: [...new Set(ids)]};
  const unchanged = previous && previous.kind === next.kind &&
    previous.ids.join('\n') === next.ids.join('\n');
  statuses.set(tabId, next);
  if (!unchanged) {
    notifyTab(tabId);
  }
};

const clearStatus = tabIds => {
  for (const id of tabIds) {
    if (statuses.delete(id)) {
      notifyTab(id);
    }
  }
};

const error = (code, message, extra = {}) => ({
  ok: false,
  error: {code, message, ...extra}
});

const success = result => ({ok: true, result});

const message = (method, params, id = randomId()) => ({
  api: API_NAME,
  version: PROTOCOL,
  method,
  id,
  params
});

const sendToExtension = (extensionId, request, timeout = GUARD_TIMEOUT) => new Promise((resolve, reject) => {
  let finished = false;
  const finish = (failure, value) => {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(timer);
    if (failure) {
      reject(failure);
    }
    else {
      resolve(value);
    }
  };
  const timer = setTimeout(() => finish(new Error('timeout')), timeout);
  pending.set(request.id, {owner: extensionId, cancel: () => finish(new Error('cancelled'))});
  try {
    const reply = chrome.runtime.sendMessage(extensionId, request);
    if (reply && typeof reply.then === 'function') {
      reply.then(value => finish(null, value), failure => finish(failure || new Error('failed')));
    }
    else if (reply !== undefined) {
      finish(null, reply);
    }
    else if (chrome.runtime.lastError) {
      finish(new Error(chrome.runtime.lastError.message));
    }
  }
  catch (e) {
    finish(e);
  }
}).finally(() => {
  pending.delete(request.id);
});

const validReply = (reply, id) => reply && reply.ok === true && reply.result &&
  typeof reply.result === 'object';

const askRound = async (guard, roundId, trigger, tabIds) => {
  const request = message('guard.round', {
    guardId: guard.id,
    roundId,
    trigger,
    tabIds,
    deadline: Date.now() + GUARD_TIMEOUT
  });
  try {
    const reply = await sendToExtension(guard.extensionId, request);
    return validReply(reply, request.id) && reply.result.allow === true;
  }
  catch (e) {
    return false;
  }
};

const applicableGuards = (klass, tabIds, round = false) => guards.filter(guard => {
  if (round) {
    return guard.round === true && guard.tabIds === null && guard.classes.includes('automatic');
  }
  if (!guard.classes.includes(klass)) {
    return false;
  }
  if (guard.tabIds === null) {
    return true;
  }
  return tabIds.some(id => guard.tabIds.includes(id));
});

const guardCanReview = (guard, klass) => {
  if (klass === 'manual') {
    return extensionGrant(guard.extensionId, 'manual');
  }
  return extensionGrant(guard.extensionId, 'review');
};

const askCandidates = async (guard, candidates, operation, klass) => {
  const offered = candidates.filter(tab => guard.tabIds === null || guard.tabIds.includes(tab.id));
  if (offered.length === 0) {
    return {guard, offered: [], denied: []};
  }
  const request = message('guard.candidates', {
    guardId: guard.id,
    operationId: operation.id,
    class: klass,
    trigger: operation.trigger,
    deadline: Date.now() + GUARD_TIMEOUT,
    candidates: offered.map(tab => ({
      id: tab.id,
      windowId: tab.windowId,
      url: tab.url || '',
      title: tab.title || '',
      pinned: tab.pinned === true,
      audible: tab.audible === true,
      incognito: tab.incognito === true
    }))
  });
  try {
    const reply = await sendToExtension(guard.extensionId, request);
    if (
      validReply(reply, request.id) &&
      Array.isArray(reply.result.deny) &&
      reply.result.deny.every(id => Number.isInteger(id))
    ) {
      return {
        guard,
        offered: offered.map(tab => tab.id),
        denied: reply.result.deny.filter(id => offered.some(tab => tab.id === id))
      };
    }
  }
  catch (e) {}
  return {guard, offered: offered.map(tab => tab.id), denied: offered.map(tab => tab.id)};
};

const restrictionsOf = ops => {
  const context = ops && ops.__apiRun;
  return context || null;
};

const filterCandidates = (tabs, context) => {
  let list = tabs.slice();
  if (!context) {
    return list;
  }
  const restrictions = context.restrictions;
  if (restrictions.includes('skip-pinned')) {
    list = list.filter(tab => tab.pinned !== true);
  }
  if (restrictions.includes('skip-audible')) {
    list = list.filter(tab => tab.audible !== true);
  }
  if (restrictions.includes('skip-incognito')) {
    list = list.filter(tab => tab.incognito !== true);
  }
  if (Number.isInteger(context.maxTabs) && context.maxTabs > 0) {
    const room = Math.max(0, context.maxTabs - context.offered);
    list = list.slice(0, room);
  }
  return list;
};

const revalidate = async tabs => {
  const result = [];
  for (const tab of tabs) {
    try {
      const current = await chrome.tabs.get(tab.id);
      if (
        current && !current.active && !current.discarded &&
        current.autoDiscardable !== false &&
        (!tab.url || !current.url || current.url === tab.url)
      ) {
        result.push(tab);
      }
    }
    catch (e) {}
  }
  return result;
};

const recordRun = (context, field, amount = 1) => {
  if (!context) {
    return;
  }
  context.summary[field] += amount;
  writeSession();
};

/**
 * Review a batch and commit the survivors. This is the only entry point for
 * new discards. The commit function is supplied by the worker, not a caller.
 */
const submit = async (token, tabs, ops = {}, options = {}) => {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return [];
  }
  const context = restrictionsOf(ops);
  const klass = token && token.manual ? 'manual' :
    options.manual === true ? 'manual' : 'automatic';
  if (!options.explicit && !context && klass === 'automatic' && externalPaused()) {
    return [];
  }

  let offered = filterCandidates(tabs, context);
  if (offered.length === 0) {
    return [];
  }
  if (context) {
    context.offered += offered.length;
  }
  recordRun(context, 'considered', offered.length);

  const operation = {
    id: token && token.roundId || randomId(),
    trigger: context ? 'requested' :
      options.trigger || (klass === 'manual' ? 'popup' : 'automatic')
  };
  const applicable = applicableGuards(klass, offered.map(tab => tab.id)).filter(guard =>
    guardCanReview(guard, klass)
  );

  if (applicable.length === 0) {
    const valid = await revalidate(offered);
    recordRun(context, 'skipped', offered.length - valid.length);
    for (const tab of valid) {
      if (ports.perform) {
        ports.perform(tab);
      }
      recordRun(context, 'discarded');
    }
    return valid.map(tab => tab.id);
  }

  const waiting = new Map();
  for (const guard of applicable) {
    if (guard.tabIds === null) {
      for (const tab of offered) {
        const list = waiting.get(tab.id) || [];
        list.push(guard.extensionId);
        waiting.set(tab.id, list);
      }
    }
    else {
      for (const tab of offered) {
        if (guard.tabIds.includes(tab.id)) {
          const list = waiting.get(tab.id) || [];
          list.push(guard.extensionId);
          waiting.set(tab.id, list);
        }
      }
    }
  }
  for (const [tabId, ids] of waiting) {
    setStatus(tabId, 'waiting', ids);
  }

  const answers = await Promise.all(applicable.map(guard =>
    askCandidates(guard, offered, operation, klass)
  ));
  const denied = new Map();
  for (const answer of answers) {
    const stillApplicable = guards.some(guard => guard.id === answer.guard.id) &&
      guardCanReview(answer.guard, klass);
    for (const id of answer.denied) {
      const list = denied.get(id) || [];
      if (stillApplicable) {
        list.push(answer.guard.extensionId);
      }
      denied.set(id, list);
    }
  }

  const allowed = [];
  for (const tab of offered) {
    if (denied.has(tab.id)) {
      const owners = denied.get(tab.id);
      if (owners.length) {
        setStatus(tab.id, 'blocked', owners);
      }
      else {
        clearStatus([tab.id]);
      }
      recordRun(context, 'declined');
    }
    else {
      allowed.push(tab);
    }
  }
  clearStatus(allowed.map(tab => tab.id));

  const valid = await revalidate(allowed);
  const validIds = new Set(valid.map(tab => tab.id));
  const skipped = allowed.filter(tab => !validIds.has(tab.id));
  clearStatus(skipped.map(tab => tab.id));
  recordRun(context, 'skipped', skipped.length);

  for (const tab of valid) {
    if (ports.perform) {
      ports.perform(tab);
    }
    recordRun(context, 'discarded');
  }
  writeSession();
  return valid.map(tab => tab.id);
};

const isManualReason = reason => reason === 'menu/2';

const beginRound = async (reason, ops = {}) => {
  await ready;
  if (!loaded) {
    return {roundId: randomId(), manual: isManualReason(reason), allowed: true};
  }
  const manual = isManualReason(reason);
  const token = {
    roundId: randomId(),
    manual,
    allowed: true
  };
  if (manual) {
    return token;
  }

  const context = restrictionsOf(ops);
  if (externalPaused() && !context) {
    token.allowed = false;
    return token;
  }

  const roundGuards = applicableGuards('automatic', [], true).filter(guard =>
    guardCanReview(guard, 'automatic')
  );
  if (roundGuards.length === 0) {
    return token;
  }

  let tabIds = [];
  try {
    const tabs = await chrome.tabs.query({});
    tabIds = tabs.map(tab => tab.id).filter(id => Number.isInteger(id));
  }
  catch (e) {
    token.allowed = false;
    return token;
  }
  const trigger = context ? 'requested' :
    reason === 'number/1' ? 'schedule' :
      reason && reason.startsWith('startup') ? 'startup' : 'automatic';
  const results = await Promise.all(roundGuards.map(guard =>
    askRound(guard, token.roundId, trigger, tabIds)
  ));
  token.allowed = results.every(Boolean);
  return token;
};

const automatic = async (tabs, options = {}) => {
  if (!active()) {
    return null;
  }
  const token = await beginRound(options.reason || 'automatic', {});
  if (token.allowed === false) {
    return [];
  }
  return submit(token, tabs, {}, options);
};

const cleanRuns = () => {
  const now = Date.now();
  let changed = false;
  for (const [id, run] of Object.entries(runs)) {
    if (run.state !== 'running' && now - run.created > RUN_RETENTION) {
      delete runs[id];
      runContexts.delete(id);
      changed = true;
    }
  }
  if (changed) {
    writeSession();
  }
};

const finishRun = (runId, state) => {
  const run = runs[runId];
  if (!run) {
    return;
  }
  run.state = state;
  run.finished = Date.now();
  if (activeRunId === runId) {
    activeRunId = null;
  }
  runContexts.delete(runId);
  writeSession();
};

const executeNormalRun = async (runId, context) => {
  try {
    if (!ports.check) {
      throw new Error('discard evaluator is unavailable');
    }
    const ops = {__apiRun: context};
    if (context.restrictions.includes('protect-forms')) {
      ops.form = true;
    }
    await ports.check(undefined, ops, 'api/run');
    finishRun(runId, 'completed');
  }
  catch (e) {
    finishRun(runId, 'failed');
  }
};

const bypassEligibility = async (context, ops, token) => {
  let tabs = await chrome.tabs.query({url: '*://*/*', discarded: false});
  tabs = tabs.filter(tab => {
    if (!tab || tab.active || tab.discarded || tab.autoDiscardable === false) {
      return false;
    }
    if (!/^(https?|ftp):/.test(tab.url || '')) {
      return false;
    }
    if (context.restrictions.includes('skip-pinned') && tab.pinned) {
      return false;
    }
    if (context.restrictions.includes('skip-audible') && tab.audible) {
      return false;
    }
    if (context.restrictions.includes('skip-incognito') && tab.incognito) {
      return false;
    }
    return true;
  });
  tabs.sort((a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0));

  if (context.restrictions.includes('protect-forms') && tabs.length) {
    const checked = [];
    for (const tab of tabs) {
      try {
        const data = await chrome.scripting.executeScript({
          target: {tabId: tab.id, allFrames: true},
          files: ['/data/inject/meta.js']
        });
        if (data.some(frame => frame && frame.result && frame.result.forms === true)) {
          continue;
        }
      }
      catch (e) {
        continue;
      }
      checked.push(tab);
    }
    tabs = checked;
  }

  if (!Number.isInteger(context.maxTabs) || context.maxTabs < 1) {
    let max = 50;
    try {
      const prefs = await chrome.storage.local.get({'max.single.discard': 50});
      max = Number(prefs['max.single.discard']) || 50;
    }
    catch (e) {}
    context.maxTabs = Math.max(1, max);
  }

  await submit(token, tabs, ops, {trigger: 'requested'});
};

const executeBypassRun = async (runId, context, ops) => {
  try {
    const token = await beginRound('api/run', ops);
    if (token.allowed !== false) {
      await bypassEligibility(context, ops, token);
    }
    finishRun(runId, 'completed');
  }
  catch (e) {
    finishRun(runId, 'failed');
  }
};

const executeRun = (runId, context, params) => {
  const ops = {__apiRun: context};
  if (params.bypass.includes('eligibility')) {
    executeBypassRun(runId, context, ops);
  }
  else {
    executeNormalRun(runId, context);
  }
};

const grantFromMessage = sender => sender && sender.id && !sender.tab ? sender.id : null;

const methodHello = (sender) => success({
  protocol: PROTOCOL,
  appVersion: chrome.runtime.getManifest().version,
  methods: [
    'hello', 'automatic.status', 'automatic.disable', 'automatic.enable',
    'run.once', 'run.get', 'guard.register', 'guard.unregister', 'discard'
  ],
  grants: cloneGrants(grants.find(entry => entry.id === sender.id)?.grants)
});

const methodStatus = async id => {
  if (!extensionGrant(id, 'control') && !extensionGrant(id, 'run')) {
    return error('denied', 'This extension is not allowed to inspect automatic discarding');
  }
  let userPaused = false;
  try {
    const data = await chrome.storage.local.get({tmp_disable: 0});
    userPaused = data.tmp_disable !== 0;
  }
  catch (e) {}
  const others = [...pauses].filter(other => other !== id);
  return success({
    pausedByUser: userPaused,
    pausedByYou: pauses.has(id),
    pausedByOthers: others.length > 0,
    automaticPaused: userPaused || pauses.size > 0,
    runInProgress: activeRunId !== null
  });
};

const methodDisable = async id => {
  if (!extensionGrant(id, 'control')) {
    return error('denied', 'This extension is not allowed to pause automatic discarding');
  }
  if (!pauses.has(id)) {
    pauses.add(id);
    await writePauses();
    if (ports.refresh) {
      ports.refresh();
    }
  }
  return success({paused: true});
};

const methodEnable = async id => {
  if (!extensionGrant(id, 'control')) {
    return error('denied', 'This extension is not allowed to resume automatic discarding');
  }
  if (pauses.delete(id)) {
    await writePauses();
    if (ports.refresh) {
      ports.refresh();
    }
  }
  return success({pausedByYou: false, automaticPaused: pauses.size > 0});
};

const validateRun = params => {
  if (!params || typeof params !== 'object') {
    return {error: error('invalid', 'params must be an object')};
  }
  if (params.maxTabs !== undefined && (!Number.isInteger(params.maxTabs) || params.maxTabs < 1 || params.maxTabs > 10000)) {
    return {error: error('invalid', 'maxTabs must be a positive integer')};
  }
  const restrictions = params.restrictions === undefined ? [] : params.restrictions;
  if (!Array.isArray(restrictions) || restrictions.some(item => !RESTRICTIONS.includes(item))) {
    return {error: error('invalid', 'restrictions contains an unsupported entry')};
  }
  const bypass = params.bypass === undefined ? [] : params.bypass;
  if (!Array.isArray(bypass) || bypass.some(item => item !== 'eligibility')) {
    return {error: error('invalid', 'bypass contains an unsupported entry')};
  }
  return {maxTabs: params.maxTabs, restrictions: [...new Set(restrictions)], bypass: [...new Set(bypass)]};
};

const methodRun = async (id, params, requestId) => {
  if (!extensionGrant(id, 'run')) {
    return error('denied', 'This extension is not allowed to request discard runs');
  }
  const valid = validateRun(params);
  if (valid.error) {
    return valid.error;
  }
  if (valid.bypass.length && !extensionGrant(id, 'bypass')) {
    return error('denied', 'This extension is not allowed to run outside configured eligibility rules');
  }

  await ready;
  cleanRuns();
  const key = `${id}\n${requestId || ''}`;
  if (requestId) {
    const duplicate = Object.values(runs).find(run => run.key === key && run.state !== 'failed');
    if (duplicate) {
      return success({runId: duplicate.id, state: duplicate.state});
    }
  }
  if (activeRunId) {
    return error('busy', 'A discard run is already in progress');
  }
  const last = rate[id] || 0;
  const now = Date.now();
  if (now - last < RUN_COOLDOWN) {
    return error('rate_limited', 'Discard runs are limited to one per minute', {
      retryAfter: RUN_COOLDOWN - (now - last)
    });
  }

  const runId = randomId();
  const context = {
    runId,
    extensionId: id,
    maxTabs: valid.maxTabs || null,
    restrictions: valid.restrictions,
    bypass: valid.bypass,
    offered: 0,
    summary: {considered: 0, discarded: 0, declined: 0, skipped: 0}
  };
  const run = {
    id: runId,
    extensionId: id,
    key,
    state: 'running',
    created: now,
    summary: context.summary
  };
  runs[runId] = run;
  activeRunId = runId;
  rate[id] = now;
  runContexts.set(runId, context);
  writeSession();
  executeRun(runId, context, valid);
  return success({runId, state: 'running'});
};

const methodRunGet = (id, params) => {
  if (!extensionGrant(id, 'run')) {
    return error('denied', 'This extension is not allowed to inspect discard runs');
  }
  if (!params || typeof params.runId !== 'string') {
    return error('invalid', 'runId is required');
  }
  cleanRuns();
  const run = runs[params.runId];
  if (!run || run.extensionId !== id) {
    return error('not_found', 'Run not found');
  }
  return success({
    runId: run.id,
    state: run.state,
    summary: {...run.summary}
  });
};

const methodGuardRegister = async (id, params) => {
  if (!params || typeof params !== 'object') {
    return error('invalid', 'params must be an object');
  }
  const classes = params.classes === undefined ? ['automatic'] : params.classes;
  if (
    !Array.isArray(classes) || classes.length === 0 ||
    classes.some(clazz => clazz !== 'automatic' && clazz !== 'manual')
  ) {
    return error('invalid', 'classes must contain automatic and/or manual');
  }
  let tabIds = null;
  if (params.tabIds !== undefined) {
    if (
      !Array.isArray(params.tabIds) || params.tabIds.length === 0 ||
      params.tabIds.some(tabId => !Number.isInteger(tabId))
    ) {
      return error('invalid', 'tabIds must be a non-empty array of tab IDs');
    }
    tabIds = [...new Set(params.tabIds)];
  }
  const round = params.round === true;
  if (round && (tabIds !== null || !classes.includes('automatic'))) {
    return error('invalid', 'round guards must cover all tabs and the automatic class');
  }
  if (classes.includes('manual') && !extensionGrant(id, 'manual')) {
    return error('denied', 'This extension is not allowed to review manual discards');
  }
  if ((classes.includes('automatic') || round) && !extensionGrant(id, 'review')) {
    return error('denied', 'This extension is not allowed to review automatic discards');
  }

  const guard = {
    id: randomId(),
    extensionId: id,
    tabIds,
    classes: [...new Set(classes)],
    round
  };
  guards.push(guard);
  writeSession();
  return success({guardId: guard.id});
};

const methodGuardUnregister = (id, params) => {
  if (!params || typeof params.guardId !== 'string') {
    return error('invalid', 'guardId is required');
  }
  const before = guards.length;
  guards = guards.filter(guard => guard.id !== params.guardId || guard.extensionId !== id);
  if (guards.length === before) {
    return error('not_found', 'Guard not found');
  }
  writeSession();
  return success({removed: true});
};

const legacyAllowed = async id => {
  if (!id) {
    return false;
  }
  const defaults = {
    'external-discard': 'reject-all',
    'external-allow': []
  };
  let prefs = defaults;
  try {
    const managed = await chrome.storage.managed.get(defaults);
    prefs = await chrome.storage.local.get(managed || defaults);
  }
  catch (e) {
    try {
      prefs = await chrome.storage.local.get(defaults);
    }
    catch (failure) {
      return false;
    }
  }
  const policy = prefs['external-discard'];
  const allow = prefs['external-allow'];
  return policy === 'allow-all' || (
    policy === 'allow-list' && Array.isArray(allow) && allow.includes(id)
  );
};

const legacyDirect = async (id, request) => {
  await ready;
  const allowed = extensionGrant(id, 'direct') || await legacyAllowed(id);
  if (!allowed) {
    return {
      error: 'denied',
      message: `Add your extension ID (${id}) to the allow list in Auto Tab Discard options`
    };
  }
  const query = request.query == null ? {} : request.query;
  if (
    typeof query !== 'object' || Array.isArray(query) ||
    ['url', 'title'].some(key => Object.hasOwn(query, key))
  ) {
    return {
      error: 'denied',
      message: 'query.url and query.title are not allowed in external discard requests'
    };
  }
  let tabs = [];
  try {
    tabs = await chrome.tabs.query(query);
  }
  catch (e) {
    return {error: 'invalid', message: 'Invalid tab query'};
  }
  if (request.forced !== true) {
    tabs = tabs.filter(tab => {
      const url = tab.url || '';
      return (url.startsWith('http') || url.startsWith('ftp')) && !tab.discarded && !tab.active;
    });
  }

  // This command is a manual discard request. Automatic guards never see it.
  // Without an applicable manual reviewer it takes the original path, including
  // the original response of all matched IDs.
  const ids = tabs.map(tab => tab.id);
  const covered = new Set();
  for (const tab of tabs) {
    const reviewed = guards.some(guard =>
      guard.classes.includes('manual') &&
      guardCanReview(guard, 'manual') &&
      (guard.tabIds === null || guard.tabIds.includes(tab.id))
    );
    if (reviewed) {
      covered.add(tab.id);
    }
  }
  const unreviewed = tabs.filter(tab => !covered.has(tab.id));
  const reviewed = tabs.filter(tab => covered.has(tab.id));
  for (const tab of unreviewed) {
    if (ports.perform) {
      ports.perform(tab);
    }
  }
  if (reviewed.length) {
    await submit(null, reviewed, {}, {manual: true, trigger: 'external'});
  }
  return ids;
};

const dispatch = async (method, id, params, request) => {
  await ready;
  switch (method) {
    case 'hello':
      return methodHello({id});
    case 'automatic.status':
      return methodStatus(id);
    case 'automatic.disable':
      return methodDisable(id);
    case 'automatic.enable':
      return methodEnable(id);
    case 'run.once':
      return methodRun(id, params, request && request.id);
    case 'run.get':
      return methodRunGet(id, params);
    case 'guard.register':
      return methodGuardRegister(id, params);
    case 'guard.unregister':
      return methodGuardUnregister(id, params);
    default:
      return error('unknown_method', `Unknown method: ${method}`);
  }
};

const externalListener = (request, sender, respond) => {
  if (!request || typeof request !== 'object' || typeof request.method !== 'string') {
    return;
  }
  const id = grantFromMessage(sender);
  if (request.method === 'memory-pressure') {
    if (!id || !ports.pressure || !['warning', 'critical'].includes(request.level)) {
      return;
    }
    ports.pressure(id, request.level).then(respond, () => respond(false));
    return true;
  }
  if (request.method === 'discard') {
    if (!id) {
      respond({error: 'denied', message: 'External discard requests must come from an extension'});
      return;
    }
    legacyDirect(id, request).then(respond, e => respond({
      error: 'failed',
      message: e.message || String(e)
    }));
    return true;
  }
  if (!id) {
    return;
  }
  if (request.version !== undefined && request.version !== PROTOCOL) {
    respond(error('version', `Protocol version ${PROTOCOL} is required`));
    return true;
  }
  dispatch(request.method, id, request.params || {}, request).then(respond, e => respond(
    error('failed', e.message || String(e))
  ));
  return true;
};

const ownOptions = sender => {
  if (!sender) {
    return false;
  }
  if (sender.id !== chrome.runtime.id) {
    return false;
  }
  if (typeof sender.url !== 'string') {
    return true;
  }
  try {
    return sender.url.startsWith(chrome.runtime.getURL('/data/options/'));
  }
  catch (e) {
    return false;
  }
};

const cleanRevoked = id => {
  if (!extensionGrant(id, 'control')) {
    pauses.delete(id);
  }
  guards = guards.flatMap(guard => {
    if (guard.extensionId !== id) {
      return [guard];
    }
    const classes = guard.classes.filter(clazz =>
      clazz === 'automatic' ? extensionGrant(id, 'review') : extensionGrant(id, 'manual')
    );
    if (classes.length === 0) {
      return [];
    }
    return [{
      ...guard,
      classes,
      round: guard.round === true && classes.includes('automatic')
    }];
  });
  for (const entry of pending.values()) {
    if (entry.owner === id) {
      entry.cancel();
    }
  }
  for (const [tabId, status] of [...statuses]) {
    if (status.ids.includes(id)) {
      const ids = status.ids.filter(owner => owner !== id);
      if (ids.length === 0) {
        statuses.delete(tabId);
      }
      else {
        statuses.set(tabId, {kind: status.kind, ids});
      }
      notifyTab(tabId);
    }
  }
};

const optionsState = async () => {
  await ready;
  let userPaused = false;
  try {
    const data = await chrome.storage.local.get({tmp_disable: 0});
    userPaused = data.tmp_disable !== 0;
  }
  catch (e) {}
  return {
    grants: normalizeGrants(grants),
    active: grants.length > 0,
    pausedByUser: userPaused,
    pausedExtensions: [...pauses],
    guards: guards.length,
    runInProgress: activeRunId !== null
  };
};

const optionsListener = (request, sender, respond) => {
  if (!request || typeof request.method !== 'string' || !request.method.startsWith('api.options.')) {
    return;
  }
  if (!ownOptions(sender)) {
    respond(error('denied', 'Options access requires the options page'));
    return true;
  }
  const run = async () => {
    await ready;
    if (request.method === 'api.options.get') {
      return success(await optionsState());
    }
    if (request.method === 'api.options.save') {
      return serial(async () => {
        const previous = new Map(grants.map(entry => [entry.id, entry.grants]));
        const next = normalizeGrants(request.params && request.params.grants);
        const removed = grants.map(entry => entry.id).filter(id => !next.some(entry => entry.id === id));
        grants = next;
        for (const id of removed) {
          pauses.delete(id);
          cleanRevoked(id);
        }
        for (const entry of next) {
          const before = previous.get(entry.id);
          if (before && GRANTS.some(name => before[name] !== entry.grants[name])) {
            cleanRevoked(entry.id);
          }
        }
        await writeGrants();
        await writePauses();
        writeSession();
        if (ports.refresh) {
          ports.refresh();
        }
        return success(await optionsState());
      });
    }
    if (request.method === 'api.options.resume') {
      return serial(async () => {
        pauses.clear();
        await writePauses();
        if (ports.refresh) {
          ports.refresh();
        }
        return success(await optionsState());
      });
    }
    if (request.method === 'api.options.revoke') {
      return serial(async () => {
        const id = request.params && request.params.id;
        grants = grants.filter(entry => entry.id !== id);
        pauses.delete(id);
        cleanRevoked(id);
        await writeGrants();
        await writePauses();
        writeSession();
        if (ports.refresh) {
          ports.refresh();
        }
        return success(await optionsState());
      });
    }
    return error('unknown_method', 'Unknown options method');
  };
  run().then(respond, e => respond(error('failed', e.message || String(e))));
  return true;
};

const load = async () => {
  try {
    const local = await chrome.storage.local.get({[LOCAL_KEY]: [], [PAUSES_KEY]: []});
    grants = normalizeGrants(local[LOCAL_KEY]);
    pauses = new Set(Array.isArray(local[PAUSES_KEY]) ? local[PAUSES_KEY].filter(id =>
      typeof id === 'string' && extensionGrant(id, 'control')
    ) : []);
  }
  catch (e) {
    grants = [];
    pauses = new Set();
  }
  try {
    const session = await chrome.storage.session.get({[SESSION_KEY]: null});
    const data = session[SESSION_KEY];
    if (data && typeof data === 'object') {
      guards = Array.isArray(data.guards) ? data.guards.filter(guard =>
        guard && typeof guard.extensionId === 'string' &&
        Array.isArray(guard.classes) &&
        (guard.tabIds === null || Array.isArray(guard.tabIds)) &&
        guard.classes.some(clazz => (clazz === 'automatic' || clazz === 'manual') &&
          guardCanReview(guard, clazz)) &&
        (guard.round !== true || (guard.tabIds === null && guard.classes.includes('automatic')))
      ) : [];
      rate = data.rate && typeof data.rate === 'object' ? data.rate : {};
      runs = data.runs && typeof data.runs === 'object' ? data.runs : {};
      for (const run of Object.values(runs)) {
        if (run.state === 'running') {
          run.state = 'interrupted';
          run.finished = Date.now();
        }
      }
    }
  }
  catch (e) {
    guards = [];
    rate = {};
    runs = {};
  }
  loaded = true;
  if (ports.refresh) {
    ports.refresh();
  }
};

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessageExternal) {
  ready = load();
  chrome.runtime.onMessageExternal.addListener(externalListener);
  chrome.runtime.onMessage.addListener(optionsListener);
}

const attach = (next = {}) => {
  for (const name of ['check', 'pressure', 'perform', 'refresh', 'refreshTab']) {
    if (typeof next[name] === 'function') {
      ports[name] = next[name];
    }
  }
  if (loaded && ports.refresh) {
    ports.refresh();
  }
};

const api = {
  attach,
  active,
  automaticPaused: externalPaused,
  beginRound,
  submit,
  automatic,
  statusDisplay,
  clearTabStatus,
  // Test and options hooks. They are not exposed through onMessageExternal.
  _test: {
    dispatch,
    externalListener,
    optionsListener,
    load,
    snapshot: () => ({
      grants, pauses: [...pauses], guards, runs, activeRunId, statuses
    })
  }
};

export {api};
