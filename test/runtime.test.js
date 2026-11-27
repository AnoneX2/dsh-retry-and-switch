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
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-log-export',
  '@deepseek-ai/dsh-typert-protocol',
].map((specifier) => [specifier, pathToFileURL(require.resolve(specifier)).href]));
registerHooks({ resolve(specifier, context, nextResolve) {
  const url = mappings.get(specifier);
  return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
} });

const { apply, Config, RetryAndSwitchService } = await import('../index.js');
const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol');
const { Session } = await import('@deepseek-ai/dsh-session');
const { serializeSessionLog } = await import('@deepseek-ai/dsh-session-log-export');

const catalog = [
  { id: 'provider-a', name: 'Provider A', models: [
    { id: 'model-alpha', name: 'Alpha', reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
    { id: 'model-delta', name: 'Beta', reasoning: { defaultEffort: 'medium', efforts: [{ id: 'medium', name: 'Medium' }] } },
  ] },
  { id: 'provider-b', name: 'Provider B', models: [
    { id: 'model-gamma', name: 'Gamma', reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] } },
  ] },
];

function fakeContext(persisted = new Map(), modelProviders = catalog) {
  const listeners = new Map();
  let service;
  let writes = 0;
  let commandRegistrations = 0;
  const warnings = [];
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
          table() {
            return {
              get: (key) => persisted.get(key),
              entries: () => persisted.entries(),
              async put(key, value) { writes++; persisted.set(key, value); },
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
  return { ctx, listeners, get service() { return service; }, get writes() { return writes; }, get commandRegistrations() { return commandRegistrations; }, warnings };
}

const cfg = { enabledSessions: [], retryIntervalMs: 0, maxRetries: 2 };
function makeAgent(id, selected = { provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }, events = []) {
  const session = Session.create(id);
  session.requestHeader = () => ({ config: selected });
  const realAppend = session.append.bind(session);
  session.append = (type, data, options) => {
    events.push({ type, data, options });
    return realAppend(type, data, options);
  };
  session.append('turn/start', { turn: 1 });
  session.append('step/start', { turn: 1, step: 1 });
  return { id, session };
}
async function invoke(listener, payload, next = async () => undefined) { return listener.call({}, payload, next); }

async function setSettings(host, agent, patch) {
  const id = String(agent.id);
  const current = await host.service.get(id);
  return host.service.set(id, { ...current, ...patch });
}

test('Host service exports silent Remote endpoints and does not depend on command logging', async () => {
  const host = fakeContext();
  await apply(host.ctx, Config({}));
  assert.deepEqual(remoteMethods(host.service).map((method) => method.method), ['get', 'set', 'catalog', 'retryStatus']);
  assert.equal(host.commandRegistrations, 0);
  assert.equal(host.service?.name, 'retryAndSwitch');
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

test('cycles configured pool A->A, B->B, C->C with UI-only retry status and finite cap', async () => {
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
  const failed = async () => {
    // Agent loop commits the failed model attempt before the Retry & Switch waterfall.
    agent.session.append('assistant/attempt', { turn: 1, step: 1, stream: [] });
    return invoke(error, { agent, turn: 1, step: 1, failure: { code: 'TRANSPORT', message: 'temporary' }, signal: new AbortController().signal });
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
  const signal = new AbortController().signal;
  agent.session.append('assistant/attempt', { turn: 1, step: 1, stream: [] });
  assert.deepEqual(await invoke(error, { agent, turn: 1, step: 1, failure: { code: 'TIMEOUT' }, signal }), { kind: 'retry' });
  assert.deepEqual(await invoke(request, { agent, turn: 1, step: 1, signal }, async () => current), {
    provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high',
  });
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
  const actual = await invoke(host.listeners.get('agent/request')[0], { agent, turn: 1, step: 1, signal: new AbortController().signal }, async () => current);
  assert.deepEqual(actual, current);
  const status = await host.service.retryStatus(String(agent.id), 0);
  assert.equal(status.events.length, 1);
  assert.match(status.events[0].text, /正在进行第 1 次自动重试，使用 provider-a\/model-alpha high/);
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

test('aborting the turn during the wait produces no UI-only retry status', async () => {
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
});

test('retry status is transient and does not alter V4 Session events', async () => {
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
