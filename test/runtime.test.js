import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Resolve test dependencies from the checkout/package installation instead of
// assuming a particular host's global DSH installation path.
const require = createRequire(import.meta.url);
const mappings = new Map([
  '@deepseek-ai/schemastery',
  'zod',
  '@deepseek-ai/dsh-storage-domain',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-typert-protocol',
].map((specifier) => [specifier, pathToFileURL(require.resolve(specifier)).href]));
registerHooks({ resolve(specifier, context, nextResolve) {
  const url = mappings.get(specifier);
  return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
} });

const { apply, Config, RetryAndSwitchService, sanitizeFailureText } = await import('../index.js');
const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol');

const catalog = [
  { id: 'provider-a', name: 'Provider A', models: [
    { id: 'model-alpha', name: 'Alpha', reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
    { id: 'model-delta', name: 'Beta', reasoning: { defaultEffort: 'medium', efforts: [{ id: 'medium', name: 'Medium' }] } },
  ] },
  { id: 'provider-b', name: 'Provider B', models: [
    { id: 'model-gamma', name: 'Gamma', reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] } },
  ] },
];

function fakeContext(persisted = new Map(), modelProviders = catalog, persistedHistory = new Map()) {
  const listeners = new Map();
  let service;
  let writes = 0;
  let commandRegistrations = 0;
  const warnings = [];
  const tables = new Map([
    ['settings', persisted],
    ['history', persistedHistory],
  ]);
  const ctx = {
    llm: {
      listProviders: () => modelProviders.map(({ id, name }) => ({ id, name })),
      async listModels(provider) {
        const item = modelProviders.find((entry) => entry.id === provider);
        if (item?.fail) throw new Error('discovery failed');
        return item?.models.map((model) => ({ provider, ...model })) ?? [];
      },
      async resolveModelInfo(provider, model) {
        const info = modelProviders.find((item) => item.id === provider)?.models.find((item) => item.id === model);
        if (!info) throw new Error('not found');
        return { provider, ...info };
      },
    },
    logger: { warn(...args) { warnings.push(args); }, error(...args) { warnings.push(args); } },
    storageDomain: {
      async open() {
        return {
          table(name = 'settings') {
            let store = tables.get(name);
            if (!store) {
              store = new Map();
              tables.set(name, store);
            }
            return {
              get: (key) => store.get(key),
              entries: () => [...store.entries()][Symbol.iterator](),
              async put(key, value) { writes++; store.set(key, value); },
              async delete(key) { return store.delete(key); },
            };
          },
          async close() {},
        };
      },
    },
    sessions: { get(id) { return { id }; } },
    reflect: { provide(name, value) { if (name === 'retryAndSwitch') service = value; } },
    plugin(Plugin, config) { service = new Plugin(ctx, config); return Promise.resolve(service); },
    commands: { register() { commandRegistrations++; throw new Error('UI must not register or execute slash commands'); } },
    effect() {},

    on(name, listener) {
      const rows = listeners.get(name) ?? [];
      rows.push(listener);
      listeners.set(name, rows);
      return () => {};
    },
  };
  return { ctx, listeners, persistedHistory, get service() { return service; }, get writes() { return writes; }, get commandRegistrations() { return commandRegistrations; }, warnings };
}

const cfg = { enabledSessions: [], retryIntervalMs: 0, maxRetries: 2 };
function makeAgent(id, selected = { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }, events = []) {
  const sessionEvents = [];
  const session = {
    requestHeader: () => ({ config: selected }),
    append(type, data, options) {
      const event = { type, data, options };
      sessionEvents.push(event);
      events.push(event);
      return event;
    },
    snapshotEvents() { return sessionEvents.slice(); },
  };
  return { id, session };
}
async function invoke(listener, payload, next = async () => undefined) { return listener.call({}, payload, next); }

async function setSettings(host, agent, patch) {
  const id = String(agent.id);
  const current = await host.service.get(id);
  return host.service.set(id, { ...current, ...patch });
}

test('Host service exports silent Remote endpoints without default parameters and enforces global vs session resources', async () => {
  const host = fakeContext();
  await apply(host.ctx, Config({}));
  const declared = remoteMethods(host.service);
  const methods = declared.map((method) => method.method);
  assert.deepEqual(methods, ['get', 'set', 'catalog', 'retryStatus', 'history', 'clearHistory']);
  // Typert gateway rejects Remote methods whose JS parameter list uses default values, destructuring, or rest params.
  for (const methodName of methods) {
    const fnSource = String(RetryAndSwitchService.prototype[methodName]);
    const match = fnSource.match(/^[^(]*\(([^)]*)\)/);
    assert.ok(match, `expected parameter list for ${methodName}`);
    assert.doesNotMatch(match[1], /[={}\[\].]/, `Remote method "${methodName}" must use plain identifier parameters only`);
  }
  // Verify gateway resource readers: session-scoped methods extract sessionId,
  // while global methods override the default `session` resolver to return `undefined`
  // so `callResources` always resolves to GLOBAL (blocking session-only peers and
  // allowing `clearHistory(null)` without tripping `resource-invalid`).
  const byMethod = new Map(declared.map((m) => [m.method, m]));
  for (const name of ['get', 'set', 'retryStatus']) {
    assert.equal(typeof byMethod.get(name)?.resources?.session, 'function', `${name} must declare session resource reader`);
    assert.equal(byMethod.get(name).resources.session('sess-1'), 'sess-1');
  }
  for (const name of ['catalog', 'history', 'clearHistory']) {
    const reader = byMethod.get(name)?.resources?.session;
    assert.equal(typeof reader, 'function', `${name} must override session resource reader to force GLOBAL`);
    assert.equal(reader('sess-1'), undefined);
    assert.equal(reader({ sessionId: 'sess-1' }), undefined);
    assert.equal(reader(null), undefined);
  }
  assert.equal(host.commandRegistrations, 0);
  assert.equal(host.service?.name, 'retryAndSwitch');
});

test('redirects switched routes via llm/stream on DSH hosts that freeze agent/request selection', async () => {
  const host = fakeContext();
  const streamed = [];
  host.ctx.llm.stream = (options) => {
    streamed.push(options);
    return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; })();
  };
  await apply(host.ctx, cfg);
  const agent = makeAgent('rc4-switch', { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' });
  agent.model = { select() {} };
  await host.service.set(String(agent.id), {
    enabled: true,
    pool: [{ provider: 'provider-b', model: 'model-gamma', reasoningEffort: 'high' }],
    retryIntervalMs: 0,
    maxRetries: 2,
  });

  const signal = new AbortController().signal;
  assert.deepEqual(await invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1, failure: { code: 'QUOTA', status: 429, message: 'rate limited' }, signal,
  }), { kind: 'retry' });

  const frozen = { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high', maxTokens: 200 };
  const returned = await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 1, signal }, async () => frozen);
  assert.deepEqual(returned, frozen, 'must preserve frozen selection on agent/request');

  const streamListener = host.listeners.get('llm/stream')[0];
  // Auxiliary llm/stream call sharing the turn signal (different model/session) must not be hijacked.
  let auxPassthrough = false;
  await invoke(streamListener, { provider: 'provider-a', model: 'title-helper', sessionId: 'rc4-switch', signal, messages: [] }, async () => { auxPassthrough = true; });
  assert.equal(auxPassthrough, true, 'unrelated auxiliary llm/stream call must pass through');
  assert.equal(streamed.length, 0);

  // Actual agent-loop stream call is redirected cleanly.
  let fallbackCalled = false;
  await invoke(streamListener, { ...frozen, sessionId: 'rc4-switch', signal, messages: [] }, async () => { fallbackCalled = true; });
  assert.equal(fallbackCalled, false);
  assert.equal(streamed.length, 1);
  assert.equal(streamed[0].provider, 'provider-b');
  assert.equal(streamed[0].model, 'model-gamma');
  assert.equal(streamed[0].reasoningEffort, 'high');

  // If a retry sets a stream override and prepareCall throws before llm/stream runs,
  // the next routeRequest must clear the stale override on the turn-shared signal.
  assert.deepEqual(await invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1, failure: { code: 'SERVER', status: 503, message: 'down' }, signal,
  }), { kind: 'retry' });
  await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 1, signal }, async () => frozen);
  // Simulate prepareCall failure followed by a plain non-retry request on the same turn signal:
  await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 2, signal }, async () => frozen);
  let passthroughAfterStale = false;
  await invoke(streamListener, { ...frozen, sessionId: 'rc4-switch', signal, messages: [] }, async () => { passthroughAfterStale = true; });
  assert.equal(passthroughAfterStale, true, 'stale streamOverride must be cleared by next routeRequest');
  assert.equal(streamed.length, 1);
});

test('defaults preserve current model, use 3s interval and unlimited retries', async () => {
  const parsed = Config({});
  assert.equal(parsed.retryIntervalMs, 3000);
  assert.equal(parsed.maxRetries, undefined);
  const host = fakeContext();
  await apply(host.ctx, parsed);
  const agent = makeAgent('default-session');
  const initial = await host.service.get(String(agent.id));
  assert.equal(initial.enabled, false);
  assert.deepEqual(initial.pool, []);
  assert.equal(initial.retryIntervalMs, 3000);
  assert.equal(initial.maxRetries, null);
  assert.deepEqual((await host.service.catalog()).map((group) => group.provider), ['provider-a', 'provider-b']);
  assert.equal(host.commandRegistrations, 0);
});

test('cycles configured pool with UI-only retry status, persistent history, and finite cap', async () => {
  const host = fakeContext();
  await apply(host.ctx, cfg);
  const recorded = [];
  const agent = makeAgent('rotation', { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }, recorded);
  await host.service.set(String(agent.id), { enabled: true, pool: [
    { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'low' },
    { provider: 'provider-b', model: 'model-gamma', reasoningEffort: 'high' },
    { provider: 'provider-a', model: 'model-delta', reasoningEffort: null },
  ], retryIntervalMs: 0, maxRetries: 3 });
  const request = host.listeners.get('agent/request')[0];
  const error = host.listeners.get('agent/request-error')[0];
  const failures = [
    { code: 'HTTP_429', status: 429, message: 'rate limit exceeded', requestId: 'req-1' },
    { code: 'TIMEOUT', message: 'upstream timed out', requestId: 'req-2' },
    { code: 'HTTP_503', status: 503, message: 'service unavailable', requestId: 'req-3' },
    { code: 'HTTP_502', status: 502, message: 'bad gateway', requestId: 'req-4' },
  ];
  let attemptIdx = 0;
  const failed = async () => {
    // Agent loop commits the failed model attempt before the Retry & Switch waterfall.
    agent.session.append('assistant/attempt', { turn: 1, step: 1, stream: [] });
    return invoke(error, { agent, turn: 1, step: 1, failure: failures[attemptIdx++], signal: new AbortController().signal });
  };
  const nextRequest = () => invoke(request, { agent, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high', maxTokens: 333 }));

  for (const [index, expected] of [
    { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'low', maxTokens: 333 },
    { provider: 'provider-b', model: 'model-gamma', reasoningEffort: 'high', maxTokens: 333 },
    { provider: 'provider-a', model: 'model-delta', maxTokens: 333 },
  ].entries()) {
    assert.deepEqual(await failed(), { kind: 'retry' });
    assert.deepEqual(await nextRequest(), expected);
    const status = await host.service.retryStatus(String(agent.id), index);
    assert.equal(status.events.length, 1);
    assert.equal(status.events[0].seq, index + 1);
    assert.match(status.events[0].text, new RegExp(`第 ${index + 1} 次自动重试`));
    assert.equal(status.events[0].at > 0, true);
    if (index === 0) assert.ok(status.events[0].text.includes('已切换至 provider-a/model-alpha low'));
    if (index === 1) assert.ok(status.events[0].text.includes('已切换至 provider-b/model-gamma high'));
    if (index === 2) assert.ok(status.events[0].text.includes('已切换至 provider-a/model-delta default'));
  }
  assert.equal(await failed(), undefined);
  assert.deepEqual(recorded.filter((event) => event.type === 'user/message'), [], 'retries must not append model-visible user messages');
  assert.equal(agent.session.snapshotEvents().some((event) => event.type === 'user/message'), false);
  assert.equal((await host.service.retryStatus(String(agent.id), 0)).events.length, 3);
  assert.deepEqual(await host.service.retryStatus(String(agent.id), 3), { events: [], latestSeq: 3 });

  const history = await host.service.history({});
  assert.equal(history.total, 4);
  assert.equal(history.summary.switch, 3);
  assert.equal(history.summary.retry, 0);
  assert.equal(history.summary.exhausted, 1);
  // Newest first: exhausted -> switch #3 -> switch #2 -> switch #1
  assert.equal(history.entries[0].kind, 'exhausted');
  assert.equal(history.entries[0].to, null);
  assert.equal(history.entries[0].failure.code, 'HTTP_502');
  assert.equal(history.entries[0].failure.status, 502);
  assert.equal(history.entries[0].outcome, 'failed');

  assert.equal(history.entries[1].kind, 'switch');
  assert.equal(history.entries[1].retry, 3);
  assert.equal(history.entries[1].from.model, 'model-gamma');
  assert.equal(history.entries[1].to.model, 'model-delta');
  assert.equal(history.entries[1].failure.code, 'HTTP_503');
  assert.equal(history.entries[1].outcome, 'failed');

  assert.equal(history.entries[3].kind, 'switch');
  assert.equal(history.entries[3].retry, 1);
  assert.equal(history.entries[3].from.reasoningEffort, 'high');
  assert.equal(history.entries[3].to.reasoningEffort, 'low');
  assert.equal(history.entries[3].failure.code, 'HTTP_429');
  assert.equal(history.entries[3].failure.status, 429);
  assert.equal(history.entries[3].failure.requestId, 'req-1');
  assert.equal(history.entries[3].outcome, 'failed');
});

test('a failed route already in the pool retries that same route first', async () => {
  const host = fakeContext();
  await apply(host.ctx, cfg);
  const current = { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' };
  const agent = makeAgent('pool-current', current);
  await host.service.set(String(agent.id), { enabled: true, pool: [
    current,
    { provider: 'provider-b', model: 'model-gamma', reasoningEffort: 'high' },
  ], retryIntervalMs: 0, maxRetries: 2 });

  const error = host.listeners.get('agent/request-error')[0];
  const request = host.listeners.get('agent/request')[0];
  const sessionEvent = host.listeners.get('session/event')[0];
  const signal = new AbortController().signal;
  agent.session.append('assistant/attempt', { turn: 1, step: 1, stream: [] });
  assert.deepEqual(await invoke(error, { agent, turn: 1, step: 1, failure: { code: 'TIMEOUT', message: 'socket hang up' }, signal }), { kind: 'retry' });
  assert.deepEqual(await invoke(request, { agent, turn: 1, step: 1, signal }, async () => current), {
    provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high',
  });
  sessionEvent(agent.session, { type: 'assistant/message' });

  const history = await host.service.history({ sessionId: 'pool-current' });
  assert.equal(history.total, 1);
  assert.equal(history.entries[0].kind, 'retry');
  assert.equal(history.entries[0].outcome, 'succeeded');
  assert.equal(history.entries[0].failure.code, 'TIMEOUT');
  assert.equal(history.entries[0].failure.message, 'socket hang up');
});

test('empty pool retries exact current model and keeps its reasoning strength', async () => {
  const host = fakeContext();
  await apply(host.ctx, cfg);
  const current = { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' };
  const recorded = [];
  const agent = makeAgent('same-model', current, recorded);
  await setSettings(host, agent, { enabled: true });
  agent.session.append('assistant/attempt', { turn: 1, step: 1, stream: [] });
  assert.deepEqual(await invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1, failure: { code: 'TRANSPORT', message: 'temporary' }, signal: new AbortController().signal,
  }), { kind: 'retry' });
  assert.deepEqual(recorded.filter((event) => event.type === 'user/message'), [], 'the retry status stays outside model context');
  const statusBefore = await host.service.retryStatus(String(agent.id), 0);
  assert.deepEqual(statusBefore, { events: [], latestSeq: 0 }, 'do not claim a switch before routing is applied');
  assert.equal((await host.service.history({})).total, 0, 'do not record retry before routing is applied');
  const actual = await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 1, signal: new AbortController().signal }, async () => current);
  assert.deepEqual(actual, current);
  const status = await host.service.retryStatus(String(agent.id), 0);
  assert.equal(status.events.length, 1);
  assert.match(status.events[0].text, /正在进行第 1 次自动重试，使用 provider-a\/model-alpha high/);
  const history = await host.service.history({});
  assert.equal(history.total, 1);
  assert.equal(history.entries[0].kind, 'retry');
  assert.equal(history.entries[0].outcome, 'pending');
});

test('history persists across restarts, supports filtering, and clears per-session or globally', async () => {
  const storedSettings = new Map();
  const storedHistory = new Map();
  const host = fakeContext(storedSettings, catalog, storedHistory);
  await apply(host.ctx, cfg);
  const sessionA = makeAgent('session-a', { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' });
  const sessionB = makeAgent('session-b', { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' });
  await setSettings(host, sessionA, { enabled: true });
  await setSettings(host, sessionB, { enabled: true, pool: [{ provider: 'provider-b', model: 'model-gamma', reasoningEffort: 'high' }] });

  const error = host.listeners.get('agent/request-error')[0];
  const request = host.listeners.get('agent/request')[0];
  const signal = new AbortController().signal;

  await invoke(error, { agent: sessionA, turn: 1, step: 1, failure: { code: 'TIMEOUT', message: 'A timed out' }, signal });
  await invoke(request, { agent: sessionA, turn: 1, step: 1, signal }, async () => ({ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }));

  await invoke(error, { agent: sessionB, turn: 1, step: 1, failure: { code: 'HTTP_500', status: 500, message: 'B failed' }, signal });
  await invoke(request, { agent: sessionB, turn: 1, step: 1, signal }, async () => ({ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }));

  // Reopen service with same durable storage and no live sessions required for history reads.
  const resumed = fakeContext(storedSettings, catalog, storedHistory);
  resumed.ctx.sessions.get = () => undefined;
  await apply(resumed.ctx, cfg);

  const all = await resumed.service.history({});
  assert.equal(all.total, 2);
  assert.equal(all.summary.retry, 1);
  assert.equal(all.summary.switch, 1);
  assert.equal(all.summary.sessions.length, 2);
  const summaryA = all.summary.sessions.find((s) => s.sessionId === 'session-a');
  const summaryB = all.summary.sessions.find((s) => s.sessionId === 'session-b');
  assert.equal(summaryA.count, 1);
  assert.equal(summaryA.retry, 1);
  assert.equal(summaryA.switch, 0);
  assert.equal(summaryA.exhausted, 0);
  assert.equal(summaryB.count, 1);
  assert.equal(summaryB.retry, 0);
  assert.equal(summaryB.switch, 1);
  assert.equal(summaryB.exhausted, 0);
  // Orphaned `pending` entries left behind by a previous Host process are reconciled on startup.
  assert.equal(all.entries.every((entry) => entry.outcome === 'failed' && typeof entry.resolvedAt === 'number'), true);

  const onlySwitch = await resumed.service.history({ kind: 'switch' });
  assert.equal(onlySwitch.total, 1);
  assert.equal(onlySwitch.entries[0].sessionId, 'session-b');

  const onlyA = await resumed.service.history({ sessionId: 'session-a' });
  assert.equal(onlyA.total, 1);
  assert.equal(onlyA.entries[0].failure.message, 'A timed out');

  assert.deepEqual(await resumed.service.clearHistory('session-a'), { cleared: 1 });
  assert.equal((await resumed.service.history({})).total, 1);
  assert.deepEqual(await resumed.service.clearHistory(null), { cleared: 1 });
  assert.equal((await resumed.service.history({})).total, 0);
});

test('per-session pool/strength/interval/limit persist and disabled sessions delegate', async () => {
  const stored = new Map();
  const host = fakeContext(stored);
  await apply(host.ctx, { ...cfg, maxRetries: null });
  const agent = makeAgent('persist');
  const saved = await host.service.set(String(agent.id), { enabled: true, pool: [
    { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'low' },
    { provider: 'provider-b', model: 'model-gamma', reasoningEffort: null },
  ], retryIntervalMs: 875, maxRetries: 7 });
  assert.equal(saved.enabled, true);
  assert.equal(saved.retryIntervalMs, 875);
  assert.equal(saved.maxRetries, 7);
  assert.deepEqual(saved.pool, [
    { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'low' },
    { provider: 'provider-b', model: 'model-gamma', reasoningEffort: null },
  ]);
  const resumed = fakeContext(stored);
  await apply(resumed.ctx, { ...cfg, enabledSessions: ['persist'] });
  assert.deepEqual(await resumed.service.get(String(agent.id)), saved);
  let delegated = false;
  await invoke(resumed.listeners.get('agent/request-error')[0], {
    agent: makeAgent('off-session'), turn: 1, step: 1, failure: { code: 'TRANSPORT' }, signal: new AbortController().signal,
  }, async () => { delegated = true; });
  assert.equal(delegated, true);
});

test('catalog includes all providers and per-model efforts; invalid pool entries are rejected', async () => {
  const host = fakeContext();
  await apply(host.ctx, cfg);
  const agent = makeAgent('validation');
  const listing = await host.service.catalog();
  assert.deepEqual(listing.map((group) => group.provider), ['provider-a', 'provider-b']);
  assert.deepEqual(listing[0].models[0].reasoningEfforts.map((effort) => effort.id), ['low', 'high']);
  assert.equal(host.commandRegistrations, 0);
  await assert.rejects(() => host.service.set(String(agent.id), { enabled: true, pool: [{ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'invalid' }], retryIntervalMs: 0, maxRetries: null }), /expected|invalid|Valid/i);
});

test('a failed provider catalog neither blocks a toggle nor validates new routes against nothing', async () => {
  const providers = [
    { id: 'provider-a', name: 'Provider A', models: [{ id: 'model-alpha', name: 'Alpha', reasoning: { efforts: [{ id: 'high', name: 'High' }] } }] },
    { id: 'provider-b', name: 'Provider B', fail: true },
  ];
  const host = fakeContext(new Map(), providers);
  await apply(host.ctx, cfg);
  const id = 'outage';
  const listing = await host.service.catalog();
  assert.equal(listing.find((group) => group.provider === 'provider-b').error.length > 0, true);

  // A provider under a discovery outage is unknown, not invalid.
  const saved = await host.service.set(id, {
    enabled: true,
    pool: [{ provider: 'provider-b', model: 'model-gamma', reasoningEffort: null }],
    retryIntervalMs: 0,
    maxRetries: null,
  });
  assert.deepEqual(saved.pool, [{ provider: 'provider-b', model: 'model-gamma', reasoningEffort: null }]);

  // An unchanged route stays usable even after its model leaves the catalog...
  providers[0].models = [];
  const toggled = await host.service.set(id, { ...saved, enabled: false });
  assert.equal(toggled.enabled, false);

  // ...while a newly added unknown model is still rejected.
  await assert.rejects(
    () => host.service.set(id, { ...saved, pool: [{ provider: 'provider-a', model: 'ghost', reasoningEffort: null }] }),
    /not currently available/,
  );
});

test('aborting the turn during the wait produces no UI-only retry status or history entry', async () => {
  const host = fakeContext();
  await apply(host.ctx, { ...cfg, retryIntervalMs: 250 });
  const recorded = [];
  const agent = makeAgent('cancel-wait', { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }, recorded);
  await setSettings(host, agent, { enabled: true });
  const controller = new AbortController();
  agent.session.append('assistant/attempt', { turn: 1, step: 1, stream: [] });
  const result = invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1, failure: { code: 'TIMEOUT' }, signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 20);
  assert.equal(await result, undefined);
  assert.deepEqual(recorded.filter((event) => event.type === 'user/message'), []);
  assert.deepEqual(await host.service.retryStatus(String(agent.id), 0), { events: [], latestSeq: 0 });
  assert.equal((await host.service.history({})).total, 0);
});

test('retry status and history do not alter V4 Session events', async () => {
  const host = fakeContext();
  await apply(host.ctx, cfg);
  const agent = makeAgent('session-events-unchanged');
  await setSettings(host, agent, { enabled: true });
  const before = agent.session.snapshotEvents();
  const result = await invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1, failure: { code: 'TIMEOUT' }, signal: new AbortController().signal,
  });
  assert.deepEqual(result, { kind: 'retry' });
  assert.deepEqual(agent.session.snapshotEvents(), before, 'retry status is out-of-band, not appended to Session');
  assert.deepEqual(await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' })), { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' });
  assert.equal((await host.service.retryStatus(String(agent.id), 0)).events.length, 1);
  assert.equal((await host.service.history({})).total, 1);
});

test('unlimited retry mode continues beyond finite test counts', async () => {
  const host = fakeContext();
  await apply(host.ctx, cfg);
  const agent = makeAgent('unlimited');
  await setSettings(host, agent, { enabled: true });
  const error = host.listeners.get('agent/request-error')[0];
  for (let step = 1; step <= 12; step++) {
    assert.deepEqual(await invoke(error, { agent, turn: 1, step, failure: { code: 'TIMEOUT' }, signal: new AbortController().signal }), { kind: 'retry' });
    host.listeners.get('session/event')[0](agent.session, { type: 'step/end' });
  }
});

test('sanitizes credentials, tokens, URL secrets, oversized messages, and unsafe request IDs before persisting history', async () => {
  const raw = [
    'Upstream failed at https://alice:superpass@api.example.com/v1/chat?api_key=secret123&token=tok_abc&ok=1',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    'x-api-key: sk-proj-1234567890abcdef123456',
    'x-goog-api-key: gemini_raw_key_99887766',
    'Cookie: __Host-session=super_cookie_secret_val',
    '{"token":"my-secret-token-value","api_key":"ibk_secretkey987654321"}',
    'double-encoded: {\\"api_key\\":\\"custom_relay_key_98765\\",\\"token\\":\\"escaped_tok_1234\\"}',
    'GitHub ghp_1234567890abcdefghij1234567890 and Google AIzaSyA1234567890123456789012345',
  ].join('\n');
  const cleaned = sanitizeFailureText(raw);
  for (const leak of [
    'superpass',
    'secret123',
    'tok_abc',
    'eyJhbGciOiJIUzI1NiJ9',
    'sk-proj-1234567890abcdef123456',
    'gemini_raw_key_99887766',
    'super_cookie_secret_val',
    'my-secret-token-value',
    'ibk_secretkey987654321',
    'custom_relay_key_98765',
    'escaped_tok_1234',
    'ghp_1234567890abcdefghij1234567890',
    'AIzaSyA1234567890123456789012345',
  ]) {
    assert.equal(cleaned.includes(leak), false, `must redact ${leak}`);
  }
  assert.ok(cleaned.includes('[REDACTED]'));
  assert.ok(cleaned.includes('ok=1'), 'non-sensitive query params stay readable');

  const huge = sanitizeFailureText('E'.repeat(1200));
  assert.equal(huge.length, 600);
  assert.equal(huge.endsWith('…'), true);
  assert.equal(sanitizeFailureText(404), '404');
  assert.equal(sanitizeFailureText(null), '');

  const host = fakeContext();
  await apply(host.ctx, cfg);
  const agent = makeAgent('sanitize-session');
  await setSettings(host, agent, { enabled: true });
  const signal = new AbortController().signal;
  await invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1,
    failure: { code: 'HTTP_401', status: 401, message: 'Bearer secret_token_xyz failed', requestId: 'sk-proj-1234567890abcdef123456' },
    signal,
  });
  await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 1, signal }, async () => ({ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }));
  const { entries } = await host.service.history({ sessionId: 'sanitize-session' });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].failure.message.includes('secret_token_xyz'), false);
  assert.ok(entries[0].failure.message.includes('Bearer [REDACTED]'));
  assert.equal(entries[0].failure.requestId, undefined, 'secret-like requestId must be dropped');
});

test('history storage write failures fail open and never block retry, model switch, or exhaustion', async () => {
  const settings = new Map();
  const host = fakeContext(settings);
  const originalOpen = host.ctx.storageDomain.open.bind(host.ctx.storageDomain);
  host.ctx.storageDomain.open = async () => {
    const domain = await originalOpen();
    const originalTable = domain.table.bind(domain);
    return {
      ...domain,
      table(name) {
        if (name !== 'history') return originalTable(name);
        return {
          get() { throw new Error('disk read failure'); },
          entries() { throw new Error('disk scan failure'); },
          async put() { throw new Error('disk full'); },
          async delete() { throw new Error('disk delete failure'); },
        };
      },
    };
  };
  await apply(host.ctx, { ...cfg, maxRetries: 1 });
  const agent = makeAgent('fail-open');
  await host.service.set(String(agent.id), {
    enabled: true,
    pool: [{ provider: 'provider-b', model: 'model-gamma', reasoningEffort: 'high' }],
    retryIntervalMs: 0,
    maxRetries: 1,
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1, failure: { code: 'HTTP_503', status: 503, message: 'overloaded' }, signal,
  }), { kind: 'retry' });
  const routed = await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 1, signal }, async () => ({ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }));
  assert.equal(routed.provider, 'provider-b');
  assert.equal(routed.model, 'model-gamma');
  // Second failure hits maxRetries=1 and still settles cleanly despite history write throwing.
  assert.equal(await invoke(host.listeners.get('agent/request-error')[0], {
    agent, turn: 1, step: 1, failure: { code: 'HTTP_502', status: 502, message: 'bad gateway' }, signal,
  }), undefined);
  assert.ok(host.warnings.length > 0, 'fail-open storage errors must be logged');
});

test('clearHistory rejects invalid sessionId arguments', async () => {
  const host = fakeContext();
  await apply(host.ctx, cfg);
  await assert.rejects(() => host.service.clearHistory(''), /sessionId must be null or a non-empty string/);
  await assert.rejects(() => host.service.clearHistory(123), /sessionId must be null or a non-empty string/);
  assert.deepEqual(await host.service.clearHistory(null), { cleared: 0 });
});
