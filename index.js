import { setTimeout as delay } from 'node:timers/promises';
import z from '@deepseek-ai/schemastery';
import { z as zod } from 'zod';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';

export const name = 'session-recovery';
export const inject = [];

const identifier = z.string().pattern(/^\S(?:.*\S)?$/u).required();
const savedRouteSchema = zod.object({
  provider: zod.string().min(1),
  model: zod.string().min(1),
  reasoningEffort: zod.string().nullable().optional(),
}).strict();
const sessionSettingsSchema = zod.object({
  enabled: zod.boolean(),
  pool: zod.union([zod.array(savedRouteSchema), zod.array(zod.number().int().nonnegative())]).optional()
    .transform((pool) => Array.isArray(pool) && pool.some((item) => typeof item === 'number') ? [] : pool),
  retryIntervalMs: zod.number().int().min(0).max(2147483647).optional(),
  maxRetries: zod.number().int().min(0).nullable().optional(),
  selectedModels: zod.array(zod.number().int().nonnegative()).optional(),
}).strict().transform(({ selectedModels: _legacy, ...settings }) => settings);
const domainSpec = defineDomain({
  name: 'session_recovery',
  version: 2,
  compatibleVersions: [1],
  tables: { settings: domainTable(sessionSettingsSchema) },
});

export const Config = z.object({
  enabledSessions: z.array(identifier).default([]),
  retryIntervalMs: z.natural().max(2147483647).default(3000),
  maxRetries: z.union([z.natural(), z.const(null)]).default(null),
});

function toCatalogModel(provider, info, resolved) {
  return {
    provider,
    model: info.id,
    name: info.name || info.id,
    reasoningEfforts: (resolved?.reasoning?.efforts ?? []).map(({ id, name }) => ({ id, name })),
    defaultEffort: resolved?.reasoning?.defaultEffort ?? null,
  };
}

async function readCatalog(llm) {
  const providers = llm.listProviders();
  return Promise.all(providers.map(async (provider) => {
    let rows;
    try { rows = await llm.listModels(provider.id); }
    catch (error) { return { provider: provider.id, providerName: provider.name, models: [], error: String(error?.message ?? error) }; }
    const models = await Promise.all(rows.map(async (info) => {
      let resolved;
      try { resolved = await llm.resolveModelInfo(provider.id, info.id); } catch { /* Effort data unavailable. */ }
      return toCatalogModel(provider.id, info, resolved);
    }));
    return { provider: provider.id, providerName: provider.name, models };
  }));
}

function normalizedSettings(table, id, defaults) {
  const stored = table.get(id);
  return {
    enabled: stored?.enabled ?? defaults.enabled,
    pool: Array.isArray(stored?.pool) ? stored.pool : [],
    retryIntervalMs: stored?.retryIntervalMs ?? defaults.retryIntervalMs,
    maxRetries: stored && Object.hasOwn(stored, 'maxRetries') ? stored.maxRetries : defaults.maxRetries,
  };
}

function routeLabel(route) {
  if (!route?.model) return 'unknown model';
  return `${route.provider ? `${route.provider}/` : ''}${route.model} ${route.reasoningEffort ?? 'default'}`;
}
function retryStatusText({ from, to, retry }) {
  const sameRoute = from.provider === to.provider && from.model === to.model
    && (from.reasoningEffort ?? null) === (to.reasoningEffort ?? null);
  return sameRoute
    ? `正在进行第 ${retry} 次自动重试，使用 ${routeLabel(to)}。`
    : `第 ${retry} 次自动重试：已切换至 ${routeLabel(to)}（此前为 ${routeLabel(from)}）。`;
}

function markRemoteMethods(ServiceClass) {
  const initializers = [];
  for (const name of ['get', 'set', 'catalog', 'retryStatus']) {
    const descriptor = Object.getOwnPropertyDescriptor(ServiceClass.prototype, name);
    const resources = name === 'catalog' ? undefined : { session: (sessionId) => sessionId };
    Remote(resources ? { name, resources } : { name })(descriptor.value, {
      kind: 'method', name, static: false, private: false,
      access: { has: (obj) => name in obj, get: (obj) => obj[name] },
      addInitializer: (initializer) => initializers.push(initializer),
    });
  }
  Object.defineProperty(ServiceClass, '_remoteInitializers', { value: initializers });
}

export class SessionRecoveryService extends TypertRemoteService {
  static inject = ['storageDomain', 'llm', 'sessions'];
  static Config = Config;
  constructor(ctx, config) {
    super(ctx, 'sessionRecovery');
    for (const initialize of this.constructor._remoteInitializers) initialize.call(this);
    this.defaults = {
      enabledSessions: new Set(config.enabledSessions),
      retryIntervalMs: config.retryIntervalMs,
      maxRetries: config.maxRetries ?? null,
    };
    this.lifetime = new AbortController();
    this.chains = new WeakMap();
    this.activeRoutes = new WeakMap();
    this.waits = new Map();
    this.retryStatuses = new Map();
    this.retrySequences = new Map();
    this.domainPromise = ctx.storageDomain.open(domainSpec);
    ctx.effect(() => async () => {
      this.lifetime.abort();
      await (await this.domainPromise).close();
    });
    ctx.on('agent/request', (payload, next) => this.routeRequest(payload, next), { prepend: true });
    ctx.on('agent/request-error', (payload, next) => this.recoverRequest(payload, next), { prepend: true });
    ctx.on('session/event', (session, event) => this.onSessionEvent(session, event));
  }
  assertLiveSession(sessionId) {
    if (!this.ctx.sessions.get(sessionId)) throw new Error(`Session ${String(sessionId)} is not currently live.`);
  }
  async get(sessionId) {
    this.assertLiveSession(sessionId);
    const table = (await this.domainPromise).table('settings');
    return this.settingsFor(table, String(sessionId));
  }
  async retryStatus(sessionId, after = 0) {
    this.assertLiveSession(sessionId);
    const id = String(sessionId);
    const now = Date.now();
    const events = (this.retryStatuses.get(id) ?? []).filter((event) => now - event.at < 10 * 60 * 1000);
    if (events.length) this.retryStatuses.set(id, events);
    else this.retryStatuses.delete(id);
    return {
      events: events.filter((event) => event.seq > after),
      latestSeq: events.at(-1)?.seq ?? 0,
    };
  }
  publishRetryStatus(sessionId, details) {
    const events = this.retryStatuses.get(sessionId) ?? [];
    const event = {
      seq: (this.retrySequences.get(sessionId) ?? 0) + 1,
      text: retryStatusText(details),
      at: Date.now(),
    };
    this.retrySequences.set(sessionId, event.seq);
    events.push(event);
    if (events.length > 32) events.splice(0, events.length - 32);
    this.retryStatuses.set(sessionId, events);
  }
  async set(sessionId, settings) {
    this.assertLiveSession(sessionId);
    const parsed = sessionSettingsSchema.parse(settings);
    const pool = parsed.pool ?? [];
    const table = (await this.domainPromise).table('settings');
    const id = String(sessionId);
    const stored = this.settingsFor(table, id);
    // Validate only the routes the caller is adding or changing: an unchanged pool
    // member whose provider is temporarily down must not block a plain toggle.
    const unchanged = (route) => stored.pool.some((saved) => saved.provider === route.provider
      && saved.model === route.model && (saved.reasoningEffort ?? null) === (route.reasoningEffort ?? null));
    const added = pool.filter((route) => !unchanged(route));
    if (added.length) {
      const catalog = await this.catalog();
      for (const route of added) {
        const group = catalog.find((item) => item.provider === route.provider);
        if (group?.error) continue; // Discovery failed: the catalog cannot judge this provider right now.
        const model = group?.models.find((item) => item.model === route.model);
        if (!model) throw new Error(`Model ${route.provider}/${route.model} is not currently available.`);
        if (route.reasoningEffort && !model.reasoningEfforts.some((effort) => effort.id === route.reasoningEffort)) {
          throw new Error(`Thinking strength ${route.reasoningEffort} is not available for ${route.provider}/${route.model}.`);
        }
      }
    }
    const saved = { ...parsed, pool };
    if (!saved.enabled) this.waits.get(id)?.abort();
    await table.put(id, saved);
    return this.settingsFor(table, id);
  }
  async catalog() { return readCatalog(this.ctx.llm); }
  settingsFor(table, id) {
    return normalizedSettings(table, id, {
      enabled: this.defaults.enabledSessions.has(id),
      retryIntervalMs: this.defaults.retryIntervalMs,
      maxRetries: this.defaults.maxRetries,
    });
  }
  async routeRequest({ agent, turn, step, signal }, next) {
    const request = await next(), id = String(agent.id);
    const table = (await this.domainPromise).table('settings');
    if (signal.aborted || this.lifetime.signal.aborted || !this.settingsFor(table, id).enabled) return request;
    const chain = this.chains.get(agent.session);
    if (!chain || chain.turn !== turn || chain.step !== step || !chain.pending) return request;
    const route = chain.pending; chain.pending = undefined;
    const from = chain.pendingFrom ?? chain.from;
    chain.pendingFrom = undefined;
    const { reasoningEffort: _oldEffort, ...controls } = request;
    this.activeRoutes.set(agent.session, route);
    this.publishRetryStatus(id, { from, to: route, retry: chain.count });
    return { ...controls, provider: route.provider, model: route.model, ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}) };
  }
  async recoverRequest({ agent, turn, step, failure, signal }, next) {
    if (signal.aborted || this.lifetime.signal.aborted) return;
    const id = String(agent.id), table = (await this.domainPromise).table('settings');
    const current = this.settingsFor(table, id);
    if (!current.enabled) return next();
    let chain = this.chains.get(agent.session);
    if (!chain || chain.turn !== turn || chain.step !== step) {
      const actual = agent.session.requestHeader()?.config;
      const active = this.activeRoutes.get(agent.session);
      const from = active ?? { provider: actual?.provider ?? '', model: actual?.model ?? '', reasoningEffort: actual?.reasoningEffort ?? null };
      const routes = current.pool.length ? current.pool : [{ ...from }];
      // The pool describes the route sequence, so if the failed request was
      // already using one of its entries, retry the *next* entry. Match effort
      // too: the same model with a different strength is a distinct route.
      const activeIndex = current.pool.length ? routes.findIndex((route) => route.provider === from.provider
        && route.model === from.model
        && (route.reasoningEffort ?? null) === (from.reasoningEffort ?? null)) : -1;
      // A selected pool is a retry cycle: the first failure retries the
      // currently selected route (A -> A), then later failures advance A -> B
      // -> C. Do not skip A merely because it already appears in the pool.
      const nextIndex = activeIndex < 0 ? 0 : activeIndex;
      chain = { turn, step, count: 0, routes, nextIndex, from };
      this.chains.set(agent.session, chain);
    } else {
      const active = this.activeRoutes.get(agent.session);
      const actual = agent.session.requestHeader()?.config;
      chain.from = active ?? { provider: actual?.provider ?? '', model: actual?.model ?? '', reasoningEffort: actual?.reasoningEffort ?? null };
    }
    if (current.maxRetries !== null && chain.count >= current.maxRetries) return;
    const wait = new AbortController(); this.waits.set(id, wait);
    const waitSignal = AbortSignal.any([signal, this.lifetime.signal, wait.signal]);
    try { if (current.retryIntervalMs > 0) await delay(current.retryIntervalMs, undefined, { signal: waitSignal }); }
    catch (error) { if (!waitSignal.aborted) throw error; }
    finally { if (this.waits.get(id) === wait) this.waits.delete(id); }
    if (waitSignal.aborted || !this.settingsFor(table, id).enabled) return;
    const from = chain.from;
    const to = chain.routes[chain.nextIndex];
    chain.pending = to;
    chain.pendingFrom = from;
    chain.nextIndex = (chain.nextIndex + 1) % chain.routes.length;
    chain.count++;
    chain.from = to;
    return { kind: 'retry' };
  }
  onSessionEvent(session, { type }) {
    if (type !== 'step/end' && type !== 'turn/end') return;
    this.chains.delete(session);
    this.activeRoutes.delete(session);
  }
}
markRemoteMethods(SessionRecoveryService);

export async function apply(ctx, config) {
  await ctx.plugin(SessionRecoveryService, config);
}
