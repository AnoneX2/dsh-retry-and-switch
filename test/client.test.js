import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// The browser bundle is a single classic script and may only require platform
// seeds; this test resolves Node-only descriptors for contract comparison.
const require = createRequire(import.meta.url);
const mappings = new Map([
  ['@deepseek-ai/dsh-typert-protocol/remote-info', pathToFileURL(require.resolve('@deepseek-ai/dsh-typert-protocol/remote-info')).href],
  ['zod', pathToFileURL(require.resolve('zod')).href],
]);
registerHooks({ resolve(specifier, context, nextResolve) {
  const url = mappings.get(specifier);
  return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
} });

const SEED_SPECIFIERS = ['react', 'react-dom'];
const RESERVED_METHOD_NAMES = new Set(['ctx', 'empty', 'invokeRemote', 'methods', 'name', 'namespace']);

function seedModules() {
  return {
    react: {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      createContext: () => ({ Provider: () => null, Consumer: () => null }),
      Fragment: { fragment: true },
      useEffect: () => undefined,
      useRef: () => ({ current: null }),
      useState: (initial) => {
        if (hookValues?.length) return [hookValues.shift(), () => undefined];
        return [typeof initial === 'function' ? initial() : initial, () => undefined];
      },
      useMemo: (factory) => factory(),
    },
    'react-dom': { createPortal: (node) => node },
  };
}

let registeredEntry;
let hookValues;
async function loadFactory() {
  const requested = [];
  const seeds = seedModules();
  if (registeredEntry === undefined) {
    globalThis.window = { __ModuleLoader__: { load: (value) => { registeredEntry = value; } } };
    try {
      await import('../client.js');
    } finally {
      delete globalThis.window;
    }
  }
  assert.equal(registeredEntry?.id, 'dsh-retry-and-switch', 'the bundle must register under its package id');
  const exports = registeredEntry.factory((specifier) => {
    requested.push(specifier);
    if (Object.hasOwn(seeds, specifier)) return seeds[specifier];
    throw new Error(`client-modules: require("${specifier}") missed the module table`);
  });
  return { plugin: exports, requested };
}

function fakeCtx(mounted) {
  const effects = [];
  const calls = [];
  const state = { enabled: true, pool: [{ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }], retryIntervalMs: 3000, maxRetries: null };
  const namespace = {
    async get(sessionId) { calls.push(['get', sessionId]); return { ok: true, value: state }; },
    async set(sessionId, settings) { calls.push(['set', sessionId, settings]); return { ok: true, value: settings }; },
    async catalog() { calls.push(['catalog']); return { ok: true, value: [] }; },
    async retryStatus(sessionId, after) { calls.push(['retryStatus', sessionId, after]); return { ok: true, value: { events: [], latestSeq: after } }; },
  };
  const remote = {
    async $mount(contribution) {
      mounted.push(contribution);
      return async () => undefined;
    },
    $on: (event) => { calls.push(['$on', event]); return () => undefined; },
  };
  const rootCtx = {
    remote,
    get: (key) => key === 'remote.sessionRecovery' && mounted.length > 0 ? namespace : undefined,
    // Cordis grants `ctx.remote.<namespace>` only inside a ctx that injected it.
    inject(deps, body) {
      calls.push(['inject', deps]);
      assert.deepEqual(deps, ['remote.sessionRecovery']);
      const childCtx = {
        remote: Object.create(remote, { sessionRecovery: { enumerable: true, value: namespace } }),
        effect: rootCtx.effect,
      };
      body(childCtx);
      return Promise.resolve({ dispose: async () => undefined });
    },
    effect(body) {
      const disposer = body();
      effects.push(disposer);
      return () => undefined;
    },
    locale: { register(namespace, dictionary) { calls.push(['locale', namespace, dictionary]); return () => undefined; } },
    slots: {
      inject(name, body) { calls.push(['slots.inject', name]); return body(); },
      register(definition, Component) { calls.push(['slots.register', definition, Component]); return () => undefined; },
    },
  };
  return { ctx: rootCtx, effects, calls };
}

// Mirrors the Client Registry's validateInvocation/validateCodec/validateWireName
// rules, which rejected the first hand-written contribution for lacking type
// symbols and create() factories.
const WIRE_NAME = /^[A-Za-z0-9_$.-]+$/;
function assertWireName(subject, value) {
  assert.equal(typeof value, 'string', `${subject} must be a string`);
  assert.ok(value !== '.' && value !== '..' && WIRE_NAME.test(value), `${subject} ${JSON.stringify(value)} is not a wire name`);
}
function assertCodec(subject, value) {
  assert.ok(value && typeof value === 'object', `${subject} must be a codec object`);
  if (value.mode === 'src-json') return;
  assert.equal(value.mode, 'strict', `${subject} must be strict`);
  assert.ok(typeof value.typeSymbol === 'string' && value.typeSymbol.length > 0, `${subject} needs a type symbol`);
  assert.equal(typeof value.create, 'function', `${subject} needs a create() factory`);
  assert.doesNotThrow(() => value.create(), `${subject} create() must not throw`);
}

function assertDirectDescriptor(descriptor, expected) {
  assert.equal(descriptor.namespace, 'sessionRecovery');
  assert.equal(descriptor.service, 'sessionRecovery');
  assert.equal(descriptor.method, expected.method);
  assert.equal(descriptor.id, `dsh-retry-and-switch#sessionRecovery/${expected.method}`);
  assert.equal(descriptor.invocation.kind, 'direct');
  assert.ok(!RESERVED_METHOD_NAMES.has(descriptor.method), `method ${descriptor.method} collides with the namespace service`);
  assertWireName('invocation namespace', descriptor.namespace);
  assertWireName('invocation method', descriptor.method);
  assert.ok(descriptor.service.length > 0 && !descriptor.service.includes('#'), 'the service key must be a segment');
  assert.ok(descriptor.id.length > 0, 'the invocation id must be nonempty');
  assert.deepEqual(descriptor.parameters.map((parameter) => parameter.wire), expected.parameters);
  assert.deepEqual(descriptor.parameters.map((parameter) => parameter.name), expected.parameters);
  const wires = new Set();
  for (const parameter of descriptor.parameters) {
    assert.equal(parameter.source, 'json');
    assertWireName('parameter name', parameter.name);
    assertWireName('parameter wire field', parameter.wire);
    assert.ok(!wires.has(parameter.wire), `wire field ${parameter.wire} repeats`);
    wires.add(parameter.wire);
    assert.equal(parameter.codec.mode, 'strict', 'the Client rejects a parameter without a strict codec');
    assert.equal(parameter.strictCodec.mode, 'strict', 'the Client rejects a parameter without a strict input codec');
    assertCodec(`parameter ${parameter.name} codec`, parameter.codec);
    assertCodec(`parameter ${parameter.name} strict codec`, parameter.strictCodec);
  }
  assertCodec('result', descriptor.result);
  return descriptor;
}

test('bundle requires only platform seeds and no package subpath', async () => {
  const { requested } = await loadFactory();
  assert.deepEqual([...new Set(requested)], SEED_SPECIFIERS);
  assert.ok(!requested.some((specifier) => specifier.includes('/remote')), 'the Remote contribution must be inlined, not required');
});

test('apply mounts one strict Direct contribution and registers the header control', async () => {
  const { plugin } = await loadFactory();
  assert.deepEqual(plugin.inject, ['slots', 'remote', 'locale']);
  const mounted = [];
  const { ctx, effects, calls } = fakeCtx(mounted);
  await plugin.apply(ctx);

  assert.equal(mounted.length, 1, 'exactly one Remote contribution is mounted');
  const contribution = mounted[0];
  assert.equal(contribution.package, 'dsh-retry-and-switch');
  assert.deepEqual(contribution.descriptors.map((descriptor) => descriptor.method), ['get', 'set', 'catalog', 'retryStatus']);
  assertDirectDescriptor(contribution.descriptors[0], { method: 'get', parameters: ['sessionId'] });
  assertDirectDescriptor(contribution.descriptors[1], { method: 'set', parameters: ['sessionId', 'settings'] });
  assertDirectDescriptor(contribution.descriptors[2], { method: 'catalog', parameters: [] });
  assertDirectDescriptor(contribution.descriptors[3], { method: 'retryStatus', parameters: ['sessionId', 'after'] });

  const slotNames = calls.filter(([kind]) => kind === 'slots.inject').map(([, name]) => name);
  assert.deepEqual(slotNames, ['shell.overlay', 'conversation.session.header.utilities']);
  const registrations = calls.filter(([kind]) => kind === 'slots.register');
  const [, overlayDefinition, OverlayComponent] = registrations[0];
  assert.equal(overlayDefinition.id, 'session-recovery.retry-toast');
  assert.equal(overlayDefinition.name, 'shell.overlay');
  assert.equal(typeof OverlayComponent, 'function');
  const [, definition] = registrations[1];
  assert.equal(definition.id, 'session-recovery-controls');
  assert.equal(definition.locale, 'sessionRecovery');
  const dictionaries = calls.find(([kind]) => kind === 'locale');
  assert.ok(dictionaries[2].en && dictionaries[2].zh, 'both locales are registered');
  // mount ownership + namespace-inject teardown + locale dictionary
  assert.equal(effects.length, 3, 'the mount, the namespace ownership and the locale dictionary are owned by ctx.effect');
});

test('slot handlers call the silent Remote and never a slash-command bridge', async () => {
  const { plugin } = await loadFactory();
  const { ctx, calls } = fakeCtx([]);
  await plugin.apply(ctx);
  const [, definition] = calls.find(([kind, registration]) => kind === 'slots.register' && registration.id === 'session-recovery-controls');
  const handlers = definition.inject();
  assert.deepEqual(Object.keys(handlers).sort(), [
    'readCatalog', 'readRetryStatus', 'readState', 'setState',
    'subscribeCatalog', 'subscribeCredentialRef', 'subscribeCredentials', 'subscribeSettings',
  ].sort());
  const read = await handlers.readState('session-1');
  assert.equal(read.enabled, true);
  assert.deepEqual(read.pool, [{ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }]);
  const settings = { enabled: true, pool: [], retryIntervalMs: 1500, maxRetries: 3 };
  assert.deepEqual(await handlers.setState('session-1', settings), settings);
  assert.deepEqual(await handlers.readCatalog(), []);
  assert.deepEqual(await handlers.readRetryStatus('session-1', 4), { events: [], latestSeq: 4 });
  assert.deepEqual(calls.filter(([kind]) => kind === 'get' || kind === 'set' || kind === 'catalog' || kind === 'retryStatus'), [
    ['get', 'session-1'],
    ['set', 'session-1', settings],
    ['catalog'],
    ['retryStatus', 'session-1', 4],
  ]);
  assert.equal(ctx.remote.commands, undefined, 'no command namespace is part of this Client');
  for (const handler of [handlers.subscribeCatalog, handlers.subscribeSettings, handlers.subscribeCredentials, handlers.subscribeCredentialRef]) {
    assert.equal(typeof handler(() => undefined), 'function');
  }
});

test('panel layout stays compact and theme-aware on touch-capable desktops', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /return window\.innerWidth <= 720;/, 'narrow sheet mode must use the actual width, not pointer/touch capability');
  assert.doesNotMatch(source, /matchMedia\('\(pointer: coarse\)'\)|navigator\.maxTouchPoints/, 'touch-capable desktop must not force mobile layout');
  assert.match(source, /data-ds-dark-theme/, 'palette fallbacks must follow the active theme');
  assert.match(source, /colorScheme === 'dark'[\s\S]*?var\(--dsw-alias-interactive-bg-hover, #34373c\)/, 'expanded button must use a subtle dark surface instead of a light fill');
  assert.match(source, /borderColor: expanded \? `var\(--dsw-alias-border-l2/);
  assert.match(source, /var\(--dsw-specific-menu, var\(--dsw-alias-bg-layer-1/);
  assert.match(source, /width:\s*isNarrow \? '100%' : 'min\(420px, calc\(100vw - 48px\)\)'/);
  assert.match(source, /gridTemplateColumns: 'minmax\(0,1fr\) auto'/, 'model rows must constrain long labels and effort controls');
});

test('inline Client descriptors match the published remote.js contract', async () => {
  const { plugin } = await loadFactory();
  const mounted = [];
  const { ctx } = fakeCtx(mounted);
  await plugin.apply(ctx);
  const { TYPERT_REMOTE } = await import('../remote.js');
  const published = TYPERT_REMOTE.descriptors.map((descriptor) => ({
    endpoint: `${descriptor.namespace}/${descriptor.method}`,
    parameters: descriptor.parameters.map((parameter) => parameter.wire),
  }));
  const bundled = mounted[0].descriptors.map((descriptor) => ({
    endpoint: `${descriptor.namespace}/${descriptor.method}`,
    parameters: descriptor.parameters.map((parameter) => parameter.wire),
  }));
  assert.deepEqual(bundled, published);
});
