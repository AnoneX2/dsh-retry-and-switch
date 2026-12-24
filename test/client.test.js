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
  const historyResponse = {
    entries: [],
    total: 0,
    summary: { total: 0, retry: 0, switch: 0, exhausted: 0, sessions: [] },
  };
  const namespace = {
    async get(sessionId) { calls.push(['get', sessionId]); return { ok: true, value: state }; },
    async set(sessionId, settings) { calls.push(['set', sessionId, settings]); return { ok: true, value: settings }; },
    async catalog() { calls.push(['catalog']); return { ok: true, value: [] }; },
    async retryStatus(sessionId, after) { calls.push(['retryStatus', sessionId, after]); return { ok: true, value: { events: [], latestSeq: after } }; },
    async history(filter) { calls.push(['history', filter]); return { ok: true, value: historyResponse }; },
    async clearHistory(sessionId) { calls.push(['clearHistory', sessionId]); return { ok: true, value: { cleared: 2 } }; },
  };
  const layout = {
    selectPanel(panelId) { calls.push(['layout.selectPanel', panelId]); },
    toggleSidebar() { calls.push(['layout.toggleSidebar']); },
  };
  const uiWorkspace = {
    openSession(sessionId) { calls.push(['uiWorkspace.openSession', sessionId]); },
  };
  const sessions = {
    list: { getSnapshot: () => ({ items: [{ id: 'session-1', title: 'Debug Retry Flow' }] }) },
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
    get: (key) => key === 'remote.retryAndSwitch' && mounted.length > 0 ? namespace : undefined,
    // Cordis grants `ctx.remote.<namespace>` and optional shell services via ctx.inject().
    inject(deps, body) {
      calls.push(['inject', deps]);
      const childCtx = {
        remote: deps.includes('remote.retryAndSwitch')
          ? Object.create(remote, { retryAndSwitch: { enumerable: true, value: namespace } })
          : remote,
        layout: deps.includes('layout') ? layout : undefined,
        uiWorkspace: deps.includes('uiWorkspace') ? uiWorkspace : undefined,
        sessions: deps.includes('sessions') ? sessions : undefined,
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
    locale: {
      register(namespace, dictionary) { calls.push(['locale', namespace, dictionary]); return () => undefined; },
      bind(namespace) { return (key) => `${namespace}.${key}`; },
    },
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
  assert.equal(descriptor.namespace, 'retryAndSwitch');
  assert.equal(descriptor.service, 'retryAndSwitch');
  assert.equal(descriptor.method, expected.method);
  assert.equal(descriptor.id, `dsh-retry-and-switch#retryAndSwitch/${expected.method}`);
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

test('apply mounts one strict Direct contribution and registers standalone page, sidebar entry, toast, and header control', async () => {
  const { plugin } = await loadFactory();
  assert.deepEqual(plugin.inject, ['slots', 'remote', 'locale']);
  const mounted = [];
  const { ctx, effects, calls } = fakeCtx(mounted);
  await plugin.apply(ctx);

  assert.equal(mounted.length, 1, 'exactly one Remote contribution is mounted');
  const contribution = mounted[0];
  assert.equal(contribution.package, 'dsh-retry-and-switch');
  assert.deepEqual(contribution.descriptors.map((descriptor) => descriptor.method), [
    'get', 'set', 'catalog', 'retryStatus', 'history', 'clearHistory',
  ]);
  assertDirectDescriptor(contribution.descriptors[0], { method: 'get', parameters: ['sessionId'] });
  assertDirectDescriptor(contribution.descriptors[1], { method: 'set', parameters: ['sessionId', 'settings'] });
  assertDirectDescriptor(contribution.descriptors[2], { method: 'catalog', parameters: [] });
  assertDirectDescriptor(contribution.descriptors[3], { method: 'retryStatus', parameters: ['sessionId', 'after'] });
  assertDirectDescriptor(contribution.descriptors[4], { method: 'history', parameters: ['filter'] });
  assertDirectDescriptor(contribution.descriptors[5], { method: 'clearHistory', parameters: ['sessionId'] });

  const slotNames = calls.filter(([kind]) => kind === 'slots.inject').map(([, name]) => name);
  assert.deepEqual(slotNames, ['main', 'sidebar.panellist', 'shell.overlay', 'conversation.session.header.utilities', 'conversation.hero.options']);
  const registrations = calls.filter(([kind]) => kind === 'slots.register');

  const [, mainDefinition, MainComponent] = registrations[0];
  assert.equal(mainDefinition.name, 'main');
  assert.equal(mainDefinition.key, 'retry-and-switch');
  assert.equal(mainDefinition.locale, 'retryAndSwitch');
  assert.equal(typeof MainComponent, 'function');

  const [, sidebarDefinition, SidebarIconComponent] = registrations[1];
  assert.equal(sidebarDefinition.name, 'sidebar.panellist');
  assert.equal(sidebarDefinition.id, 'retry-and-switch');
  assert.equal(sidebarDefinition.locale, 'retryAndSwitch');
  assert.equal(sidebarDefinition.label(), 'retryAndSwitch.panel');
  assert.equal(typeof SidebarIconComponent, 'function');

  const [, overlayDefinition, OverlayComponent] = registrations[2];
  assert.equal(overlayDefinition.id, 'retry-and-switch.retry-toast');
  assert.equal(overlayDefinition.name, 'shell.overlay');
  assert.equal(typeof OverlayComponent, 'function');

  const [, headerDefinition] = registrations[3];
  assert.equal(headerDefinition.id, 'retry-and-switch-controls');
  assert.equal(headerDefinition.locale, 'retryAndSwitch');

  const [, heroDefinition] = registrations[4];
  assert.equal(heroDefinition.id, 'retry-and-switch-hero-controls');
  assert.equal(heroDefinition.name, 'conversation.hero.options');
  assert.equal(heroDefinition.inject().variant, 'hero');

  const dictionaries = calls.find(([kind]) => kind === 'locale');
  assert.ok(dictionaries[2].en && dictionaries[2].zh, 'both locales are registered');
  assert.ok(dictionaries[2].en.panel && dictionaries[2].zh.panel, 'both locales define the panel title');
  // mount ownership + 4 ctx.inject teardowns + locale dictionary
  assert.equal(effects.length, 6);
});

test('slot handlers call the silent Remote and support navigating to the standalone history page', async () => {
  const { plugin } = await loadFactory();
  const { ctx, calls } = fakeCtx([]);
  await plugin.apply(ctx);

  const [, headerDef] = calls.find(([kind, registration]) => kind === 'slots.register' && registration.id === 'retry-and-switch-controls');
  const handlers = headerDef.inject();
  assert.deepEqual(Object.keys(handlers).sort(), [
    'openHistory', 'readCatalog', 'readRetryStatus', 'readState', 'setState',
    'subscribeCatalog', 'subscribeCredentialRef', 'subscribeCredentials', 'subscribeSettings',
  ].sort());
  const read = await handlers.readState('session-1');
  assert.equal(read.enabled, true);
  assert.deepEqual(read.pool, [{ provider: 'provider-a', model: 'model-alpha', reasoningEffort: 'high' }]);
  const settings = { enabled: true, pool: [], retryIntervalMs: 1500, maxRetries: 3 };
  assert.deepEqual(await handlers.setState('session-1', settings), settings);
  assert.deepEqual(await handlers.readCatalog(), []);
  assert.deepEqual(await handlers.readRetryStatus('session-1', 4), { events: [], latestSeq: 4 });
  handlers.openHistory('session-1');

  const [, mainDef] = calls.find(([kind, registration]) => kind === 'slots.register' && registration.name === 'main');
  const mainHandlers = mainDef.inject();
  const history = await mainHandlers.readHistory({ sessionId: 'session-1', kind: 'all' });
  assert.equal(history.total, 0);
  assert.deepEqual(await mainHandlers.clearHistory('session-1'), { cleared: 2 });
  assert.equal(mainHandlers.readSessionTitles().get('session-1'), 'Debug Retry Flow');
  assert.equal(mainHandlers.canOpenSession(), true);
  mainHandlers.openSession('session-1');

  assert.deepEqual(calls.filter(([kind]) => ['get', 'set', 'catalog', 'retryStatus', 'history', 'clearHistory'].includes(kind)), [
    ['get', 'session-1'],
    ['set', 'session-1', settings],
    ['catalog'],
    ['retryStatus', 'session-1', 4],
    ['history', { sessionId: 'session-1', kind: 'all' }],
    ['clearHistory', 'session-1'],
  ]);
  assert.ok(calls.some(([kind, id]) => kind === 'layout.selectPanel' && id === 'retry-and-switch'));
  assert.ok(calls.some(([kind, id]) => kind === 'uiWorkspace.openSession' && id === 'session-1'));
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

test('deferred Remote $mount resolved after teardown immediately unmounts without leaking', async () => {
  const { plugin } = await loadFactory();
  let resolveMount;
  let unmountCalls = 0;
  const mounted = [];
  const { ctx, effects } = fakeCtx(mounted);
  ctx.remote.$mount = (contribution) => {
    mounted.push(contribution);
    return new Promise((resolve) => {
      resolveMount = resolve;
    });
  };
  await plugin.apply(ctx);
  assert.equal(mounted.length, 1);

  // Teardown runs BEFORE $mount settles (HMR / disable race).
  for (const dispose of effects) {
    if (typeof dispose === 'function') await dispose();
  }
  assert.equal(unmountCalls, 0);

  // Now $mount finally resolves: it must immediately invoke the returned unmount().
  resolveMount(async () => { unmountCalls++; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(unmountCalls, 1, 'late-resolving $mount after teardown must immediately unmount');
});

test('history page ignores a slower stale refresh when a newer query already resolved', async () => {
  const { plugin } = await loadFactory();
  const { ctx, calls } = fakeCtx([]);
  await plugin.apply(ctx);
  const [, mainDef, RetryHistoryPage] = calls.find(([kind, reg]) => kind === 'slots.register' && reg.name === 'main');
  assert.equal(typeof RetryHistoryPage, 'function');
  assert.equal(mainDef.key, 'retry-and-switch');

  // Verify behavioral sequencing by rendering RetryHistoryPage with stateful hooks and two deferred readHistory calls.
  const states = [];
  const refs = [];
  const effects = [];
  let cursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let tree;
  let latestData = null;

  const statefulReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: { fragment: true },
    useMemo: (fn) => fn(),
    useRef: (init) => {
      const idx = refCursor++;
      if (refs[idx] === undefined) refs[idx] = { current: init };
      return refs[idx];
    },
    useState: (init) => {
      const idx = cursor++;
      if (states[idx] === undefined) states[idx] = typeof init === 'function' ? init() : init;
      const setter = (val) => {
        states[idx] = typeof val === 'function' ? val(states[idx]) : val;
        if (states[idx] && typeof states[idx] === 'object' && 'summary' in states[idx]) latestData = states[idx];
      };
      return [states[idx], setter];
    },
    useEffect: (fn) => {
      const idx = effectCursor++;
      if (!effects[idx]) effects[idx] = fn;
    },
  };

  let entry;
  globalThis.window = { __ModuleLoader__: { load: (v) => { entry = v; } }, innerWidth: 1440, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} };
  const freshModuleUrl = new URL(`../client.js?race=${Date.now()}`, import.meta.url);
  try { await import(freshModuleUrl); } finally { delete globalThis.window; }
  const freshPlugin = entry.factory((spec) => spec === 'react' ? statefulReact : { createPortal: (n) => n });
  const freshCalls = [];
  const freshFake = fakeCtx([]);
  const origRegister = freshFake.ctx.slots.register;
  freshFake.ctx.slots.register = (def, Comp) => { freshCalls.push([def, Comp]); return origRegister(def, Comp); };
  await freshPlugin.apply(freshFake.ctx);
  const [, PageComp] = freshCalls.find(([def]) => def.name === 'main');

  const resolvers = [];
  const readHistory = () => new Promise((resolve) => { resolvers.push(resolve); });
  const render = () => {
    cursor = 0; refCursor = 0; effectCursor = 0;
    tree = PageComp({
      t: (k) => k,
      useFocus: () => ({ sessionId: null, seq: 0 }),
      readHistory,
      clearHistory: async () => ({ cleared: 0 }),
      readSessionTitles: () => new Map(),
      openSession: () => undefined,
      canOpenSession: () => false,
    });
  };
  const findButton = (node, pred) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) { for (const n of node) { const r = findButton(n, pred); if (r) return r; } return null; }
    if (node.type === 'button' && pred(node)) return node;
    return findButton(node.children, pred);
  };

  render();
  // Fire mount effects (starts request #1).
  const cleanups = effects.map((fn) => fn?.()).filter((c) => typeof c === 'function');
  try {
    assert.equal(resolvers.length, 1);

    // Trigger manual refresh (starts request #2 while request #1 is still pending).
    const refreshBtn = findButton(tree, (b) => JSON.stringify(b.children).includes('"refresh"'));
    assert.ok(refreshBtn, 'Refresh button must exist');
    refreshBtn.props.onClick();
    assert.equal(resolvers.length, 2);

    // Request #2 resolves FIRST with fresh data.
    const freshPayload = { entries: [], total: 0, summary: { total: 9, retry: 1, switch: 8, exhausted: 0, sessions: [] } };
    resolvers[1](freshPayload);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(latestData, freshPayload);

    // Stale request #1 resolves LATER — must be ignored!
    const stalePayload = { entries: [], total: 0, summary: { total: 1, retry: 1, switch: 0, exhausted: 0, sessions: [] } };
    resolvers[0](stalePayload);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(latestData, freshPayload, 'stale older response must not overwrite newer response');
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
});

test('history page guards stale responses against newer filter queries and implements modal focus management', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /const reqId = \+\+requestIdRef\.current;/, 'history queries must be sequenced with a monotonic request id');
  assert.match(source, /if \(!mountedRef\.current \|\| reqId !== requestIdRef\.current\) return;/, 'stale history responses must not overwrite newer state');
  assert.match(source, /confirmClearAll'\)\}\s*\(\$\{clearCount\}\)/, 'clear confirmation button must show the record count being removed');
  assert.match(source, /triggerRef\.current\?\.focus\?\.\(\)/, 'closing dialog must restore focus to the trigger button');
  assert.match(source, /isModal && event\.key === 'Tab' && popoverRef\.current/, 'modal dialog must trap Tab focus');
  assert.match(source, /onClick: \(event\) => \{ event\.preventDefault\(\); event\.stopPropagation\(\); setExpanded\(\(open\) => !open\); \}/, 'trigger button must toggle on click so keyboard Enter/Space works');
  assert.match(source, /cancelAnimationFrame\(rafId\)/, 'initial dialog focus requestAnimationFrame must be cleaned up');
  assert.match(source, /if \(!sessionId\) return null;/, 'session controls must guard missing sessionId');
  assert.match(source, /exhaustedSuffix: ' 次'/, 'Chinese exhausted label must include 次 suffix');
  assert.match(source, /stickyModelSlots/, 'model identity colors must remain stable across filter switches');
  assert.match(source, /clearTimeout\(timer\)/, 'withNamespace fallback timeout must be cleaned up');
});

test('session controls guard missing sessionId and toggle via keyboard-accessible onClick', async () => {
  const { plugin } = await loadFactory();
  const { ctx, calls } = fakeCtx([]);
  await plugin.apply(ctx);
  const [, headerDef, ControlsComp] = calls.find(([kind, reg]) => kind === 'slots.register' && reg.id === 'retry-and-switch-controls');
  const handlers = headerDef.inject();
  // When sessionId is absent, component renders null without crashing.
  const emptyTree = ControlsComp({ ...handlers, sessionId: '', t: (k) => k });
  assert.equal(emptyTree, null);
  // When sessionId is present, trigger button exposes onClick toggle.
  const tree = ControlsComp({ ...handlers, sessionId: 'session-1', t: (k) => k });
  const btn = tree.children.find((child) => child?.type === 'button');
  assert.ok(btn, 'trigger button must render');
  assert.equal(typeof btn.props.onClick, 'function');
  let prevented = false;
  let stopped = false;
  btn.props.onClick({ preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
});
