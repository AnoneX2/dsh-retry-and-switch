import { setTimeout as delay } from 'node:timers/promises';
import z from '@deepseek-ai/schemastery';
import { z as zod } from 'zod';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';

export const name = 'retry-and-switch';
export const inject = [];

const MAX_HISTORY_ENTRIES = 500;
const MAX_FAILURE_MESSAGE_LEN = 600;
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9_.:/-]{1,128}$/;

const identifier = z.string().pattern(/^\S(?:.*\S)?$/u).required();
const savedRouteSchema = zod.object({
  provider: zod.string().min(1),
  model: zod.string().min(1),
  reasoningEffort: zod.string().nullable().optional(),
}).strict();
const historyRouteSchema = zod.object({
  provider: zod.string(),
  model: zod.string(),
  reasoningEffort: zod.string().nullable().optional(),
}).strict();
const failureInfoSchema = zod.object({
  code: zod.string().optional(),
  message: zod.string().optional(),
  status: zod.number().int().optional(),
  providerRetryAfterMs: zod.number().int().nonnegative().optional(),
  requestId: zod.string().optional(),
}).strict();
const historyEntrySchema = zod.object({
  id: zod.string().min(1),
  seq: zod.number().int().nonnegative(),
  sessionId: zod.string().min(1),
  turn: zod.number().int().nonnegative(),
  step: zod.number().int().nonnegative(),
  retry: zod.number().int().nonnegative(),
  kind: zod.enum(['retry', 'switch', 'exhausted']),
  at: zod.number().int().nonnegative(),
  failedAt: zod.number().int().nonnegative(),
  waitMs: zod.number().int().nonnegative(),
  from: historyRouteSchema,
  to: historyRouteSchema.nullable(),
  failure: failureInfoSchema,
  outcome: zod.enum(['pending', 'succeeded', 'failed']).optional(),
  resolvedAt: zod.number().int().nonnegative().nullable().optional(),
}).strict();
const historyFilterSchema = zod.object({
  sessionId: zod.string().min(1).nullable().optional(),
  kind: zod.enum(['all', 'retry', 'switch', 'exhausted']).optional(),
  limit: zod.number().int().min(1).max(MAX_HISTORY_ENTRIES).optional(),
}).strict().optional();
const sessionSettingsSchema = zod.object({
  enabled: zod.boolean(),
  pool: zod.union([zod.array(savedRouteSchema), zod.array(zod.number().int().nonnegative())]).optional()
    .transform((pool) => Array.isArray(pool) && pool.some((item) => typeof item === 'number') ? [] : pool),
  retryIntervalMs: zod.number().int().min(0).max(2147483647).optional(),
  maxRetries: zod.number().int().min(0).nullable().optional(),
  selectedModels: zod.array(zod.number().int().nonnegative()).optional(),
}).strict().transform(({ selectedModels: _legacy, ...settings }) => settings);
const domainSpec = defineDomain({
  name: 'retry_and_switch',
  version: 3,
  compatibleVersions: [1, 2],
  tables: {
    settings: domainTable(sessionSettingsSchema),
    history: domainTable(historyEntrySchema),
  },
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

function normalizeRoute(route) {
  return {
    provider: typeof route?.provider === 'string' ? route.provider : '',
    model: typeof route?.model === 'string' ? route.model : '',
    reasoningEffort: typeof route?.reasoningEffort === 'string' && route.reasoningEffort.length > 0 ? route.reasoningEffort : null,
  };
}

function isSameRoute(a, b) {
  return (a?.provider ?? '') === (b?.provider ?? '')
    && (a?.model ?? '') === (b?.model ?? '')
    && (a?.reasoningEffort ?? null) === (b?.reasoningEffort ?? null);
}

export function sanitizeFailureText(raw) {
  if (raw === undefined || raw === null) return '';
  let text = String(raw)
    // Strip ANSI escape sequences and control characters (preserving tabs/newlines).
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .trim();
  if (!text) return '';
  // Redact basic-auth userinfo in URLs (e.g. https://user:pass@host).
  text = text.replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@');
  // Redact sensitive URL query / form parameters.
  text = text.replace(
    /([?&](?:api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|auth|secret|password|passwd|pwd|sig|signature|session[_-]?token)=)([^&#\s"'<>]+)/gi,
    '$1[REDACTED]',
  );
  // Redact Authorization / API key / Cookie headers.
  text = text.replace(
    /\b(authorization|proxy-authorization|x-api-key|x-goog-api-key|api-key|x-auth-token|cookie|set-cookie)\s*([:=])\s*(?:Bearer\s+|Basic\s+)?(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
    '$1$2 [REDACTED]',
  );
  // Redact standalone Bearer / Basic credentials.
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');
  // Redact JSON / key-value secret fields (including double-encoded escaped JSON like \"api_key\":\"...\").
  text = text.replace(
    /((?:\\?["'])?(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|client_secret|authorization)(?:\\?["'])?\s*:\s*)(\\?["'])((?:(?!\2)[^"'\r\n]){4,})(\2)/gi,
    '$1$2[REDACTED]$4',
  );
  // Redact well-known API key / token prefixes.
  text = text.replace(
    /\b(?:sk-(?:proj-|live-|test-|ant-api\d+-)?[A-Za-z0-9_-]{12,}|ibk_[A-Za-z0-9_-]{10,}|ibp_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16})\b/g,
    '[REDACTED]',
  );
  return text.length > MAX_FAILURE_MESSAGE_LEN
    ? `${text.slice(0, MAX_FAILURE_MESSAGE_LEN - 1)}…`
    : text;
}

function sanitizeRequestId(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_REQUEST_ID_RE.test(trimmed)) return undefined;
  if (/^(?:sk-|ibk_|ibp_|gh[pousr]_|AIza|xox[baprs]-|AKIA)/i.test(trimmed)) return undefined;
  return trimmed;
}

function serializeFailure(failure) {
  if (!failure || typeof failure !== 'object') {
    if (failure === undefined || failure === null) return {};
    const sanitized = sanitizeFailureText(failure);
    return sanitized ? { message: sanitized } : {};
  }
  const info = {};
  if (typeof failure.code === 'string' && failure.code.trim()) info.code = failure.code.trim().slice(0, 120);
  if (failure.message !== undefined && failure.message !== null) {
    const sanitized = sanitizeFailureText(failure.message);
    if (sanitized) info.message = sanitized;
  }
  if (typeof failure.status === 'number' && Number.isInteger(failure.status)) info.status = failure.status;
  if (typeof failure.providerRetryAfterMs === 'number' && Number.isInteger(failure.providerRetryAfterMs) && failure.providerRetryAfterMs >= 0) {
    info.providerRetryAfterMs = failure.providerRetryAfterMs;
  }
  const requestId = sanitizeRequestId(failure.requestId);
  if (requestId) info.requestId = requestId;
  return info;
}

function routeLabel(route) {
  if (!route?.model) return 'unknown model';
  return `${route.provider ? `${route.provider}/` : ''}${route.model} ${route.reasoningEffort ?? 'default'}`;
}
function retryStatusText({ from, to, retry }) {
  return isSameRoute(from, to)
    ? `正在进行第 ${retry} 次自动重试，使用 ${routeLabel(to)}。`
    : `第 ${retry} 次自动重试：已切换至 ${routeLabel(to)}（此前为 ${routeLabel(from)}）。`;
}

function compareHistoryNewest(a, b) {
  if (b.at !== a.at) return b.at - a.at;
  return b.seq - a.seq;
}

function markRemoteMethods(ServiceClass) {
  const initializers = [];
  // Explicitly override the default `session` resource resolver to return
  // `undefined` on global methods so DSH's `callResources` always resolves them
  // to the built-in `global` authorization resource:
  // 1. Session-only peers cannot bypass authorization via `filter.sessionId`.
  // 2. Non-owner global peers calling `clearHistory(null)` avoid `resource-invalid`
  //    from the default `sessionId` parameter resolver.
  const globalMethods = new Set(['catalog', 'history', 'clearHistory']);
  for (const name of ['get', 'set', 'catalog', 'retryStatus', 'history', 'clearHistory']) {
    const descriptor = Object.getOwnPropertyDescriptor(ServiceClass.prototype, name);
    const resources = globalMethods.has(name)
      ? { session: () => undefined }
      : { session: (sessionId) => sessionId };
    Remote({ name, resources })(descriptor.value, {
      kind: 'method', name, static: false, private: false,
      access: { has: (obj) => name in obj, get: (obj) => obj[name] },
      addInitializer: (initializer) => initializers.push(initializer),
    });
  }
  Object.defineProperty(ServiceClass, '_remoteInitializers', { value: initializers });
}

export class RetryAndSwitchService extends TypertRemoteService {
  static inject = ['storageDomain', 'llm', 'sessions'];
  static Config = Config;
  constructor(ctx, config) {
    super(ctx, 'retryAndSwitch');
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
    this.streamOverrides = new WeakMap();
    this.retryStatuses = new Map();
    this.retrySequences = new Map();
    this.historySeq = 0;
    this.historySeqInitialized = false;
    this.historyWriteChain = Promise.resolve();
    this.domainPromise = ctx.storageDomain.open(domainSpec);
    ctx.effect(() => async () => {
      this.lifetime.abort();
      await this.historyWriteChain.catch(() => undefined);
      await (await this.domainPromise).close();
    });
    ctx.on('agent/request', (payload, next) => this.routeRequest(payload, next), { prepend: true });
    ctx.on('llm/stream', (options, next) => this.redirectStream(options, next), { prepend: true });
    ctx.on('agent/request-error', (payload, next) => this.recoverRequest(payload, next), { prepend: true });
    ctx.on('session/event', (session, event) => this.onSessionEvent(session, event));
  }
  assertLiveSession(sessionId) {
    if (!this.ctx.sessions.get(sessionId)) throw new Error(`Session ${String(sessionId)} is not currently live.`);
  }
  async historyTable() {
    const domain = await this.domainPromise;
    return domain.table('history');
  }
  async initHistoryTable(table) {
    if (this.historySeqInitialized) return;
    let maxSeq = 0;
    const orphaned = [];
    for (const [key, entry] of table.entries()) {
      if (typeof entry?.seq === 'number' && entry.seq > maxSeq) maxSeq = entry.seq;
      if (entry?.outcome === 'pending') orphaned.push([key, entry]);
    }
    this.historySeq = maxSeq;
    this.historySeqInitialized = true;
    // Any entry left `pending` in persistent storage from a previous Host process
    // will never receive an in-memory completion event after restart; reconcile it.
    if (orphaned.length) {
      const resolvedAt = Date.now();
      for (const [key, entry] of orphaned) {
        try {
          await table.put(key, { ...entry, outcome: 'failed', resolvedAt: entry.resolvedAt ?? resolvedAt });
        } catch (error) {
          this.ctx.logger?.warn?.('[retry-and-switch] orphaned history reconciliation failed:', error);
        }
      }
    }
  }
  enqueueHistoryWrite(task, { failOpen = false } = {}) {
    const run = failOpen
      ? async () => {
        try { return await task(); }
        catch (error) {
          this.ctx.logger?.warn?.('[retry-and-switch] history write failed (fail-open):', error);
          return null;
        }
      }
      : task;
    const next = this.historyWriteChain.then(run, run);
    this.historyWriteChain = next.catch((error) => {
      this.ctx.logger?.warn?.('[retry-and-switch] history write failed:', error);
    });
    return next;
  }
  recordHistoryEntry(fields) {
    return this.enqueueHistoryWrite(async () => {
      const table = await this.historyTable();
      await this.initHistoryTable(table);
      const seq = ++this.historySeq;
      const id = `${String(fields.at).padStart(13, '0')}-${String(seq).padStart(6, '0')}`;
      const entry = historyEntrySchema.parse({ ...fields, id, seq });
      await table.put(id, entry);
      const all = [...table.entries()];
      if (all.length > MAX_HISTORY_ENTRIES) {
        all.sort(([, a], [, b]) => compareHistoryNewest(a, b));
        const staleKeys = all.slice(MAX_HISTORY_ENTRIES).map(([key]) => key);
        if (typeof table.delete === 'function') {
          for (const key of staleKeys) await table.delete(key);
        }
      }
      return entry;
    }, { failOpen: true });
  }
  resolveHistoryEntry(entryId, outcome, resolvedAt = Date.now()) {
    if (!entryId) return Promise.resolve(null);
    return this.enqueueHistoryWrite(async () => {
      const table = await this.historyTable();
      const existing = table.get(entryId);
      if (!existing || existing.outcome === outcome) return null;
      await table.put(entryId, { ...existing, outcome, resolvedAt });
      return entryId;
    }, { failOpen: true });
  }
  async get(sessionId) {
    this.assertLiveSession(sessionId);
    const table = (await this.domainPromise).table('settings');
    return this.settingsFor(table, String(sessionId));
  }
  async retryStatus(sessionId, after) {
    this.assertLiveSession(sessionId);
    const id = String(sessionId);
    const cursor = typeof after === 'number' ? after : 0;
    const now = Date.now();
    const events = (this.retryStatuses.get(id) ?? []).filter((event) => now - event.at < 10 * 60 * 1000);
    if (events.length) this.retryStatuses.set(id, events);
    else this.retryStatuses.delete(id);
    return {
      events: events.filter((event) => event.seq > cursor),
      latestSeq: events.at(-1)?.seq ?? 0,
    };
  }
  async history(filter) {
    await this.historyWriteChain.catch(() => undefined);
    const parsed = historyFilterSchema.parse(filter ?? {}) ?? {};
    const table = await this.historyTable();
    if (!this.historySeqInitialized) {
      await this.enqueueHistoryWrite(() => this.initHistoryTable(table), { failOpen: true });
    }
    const all = [...table.entries()].map(([, value]) => value).sort(compareHistoryNewest);
    const sessionCounts = new Map();
    let retryCount = 0;
    let switchCount = 0;
    let exhaustedCount = 0;
    for (const entry of all) {
      if (entry.kind === 'retry') retryCount++;
      else if (entry.kind === 'switch') switchCount++;
      else if (entry.kind === 'exhausted') exhaustedCount++;
      const existing = sessionCounts.get(entry.sessionId);
      if (existing) {
        existing.count++;
        if (entry.kind === 'retry') existing.retry++;
        else if (entry.kind === 'switch') existing.switch++;
        else if (entry.kind === 'exhausted') existing.exhausted++;
        if (entry.at > existing.lastAt) existing.lastAt = entry.at;
      } else {
        sessionCounts.set(entry.sessionId, {
          sessionId: entry.sessionId,
          count: 1,
          retry: entry.kind === 'retry' ? 1 : 0,
          switch: entry.kind === 'switch' ? 1 : 0,
          exhausted: entry.kind === 'exhausted' ? 1 : 0,
          lastAt: entry.at,
        });
      }
    }
    const sessions = [...sessionCounts.values()].sort((a, b) => b.lastAt - a.lastAt);
    let filtered = all;
    if (parsed.sessionId) filtered = filtered.filter((entry) => entry.sessionId === parsed.sessionId);
    if (parsed.kind && parsed.kind !== 'all') filtered = filtered.filter((entry) => entry.kind === parsed.kind);
    const limit = parsed.limit ?? MAX_HISTORY_ENTRIES;
    return {
      entries: filtered.slice(0, limit),
      total: filtered.length,
      summary: {
        total: all.length,
        retry: retryCount,
        switch: switchCount,
        exhausted: exhaustedCount,
        sessions,
      },
    };
  }
  async clearHistory(sessionId) {
    const targetSessionId = sessionId ?? null;
    if (targetSessionId !== null && (typeof targetSessionId !== 'string' || targetSessionId.length === 0)) {
      throw new Error('sessionId must be null or a non-empty string.');
    }
    let cleared = 0;
    await this.enqueueHistoryWrite(async () => {
      const table = await this.historyTable();
      const keys = [];
      for (const [key, entry] of table.entries()) {
        if (targetSessionId === null || entry.sessionId === targetSessionId) keys.push(key);
      }
      if (typeof table.delete === 'function') {
        for (const key of keys) {
          if (await table.delete(key)) cleared++;
        }
      }
    });
    return { cleared };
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
    if (signal) this.streamOverrides.delete(signal);
    const request = await next(), id = String(agent.id);
    const table = (await this.domainPromise).table('settings');
    if (signal.aborted || this.lifetime.signal.aborted || !this.settingsFor(table, id).enabled) return request;
    const chain = this.chains.get(agent.session);
    if (!chain || chain.turn !== turn || chain.step !== step || !chain.pending) return request;
    const route = normalizeRoute(chain.pending); chain.pending = undefined;
    const from = normalizeRoute(chain.pendingFrom ?? chain.from);
    chain.pendingFrom = undefined;
    const failure = chain.pendingFailure ?? {};
    const failedAt = chain.pendingFailedAt ?? Date.now();
    const waitMs = chain.pendingWaitMs ?? 0;
    chain.pendingFailure = undefined;
    chain.pendingFailedAt = undefined;
    chain.pendingWaitMs = undefined;
    const { reasoningEffort: _oldEffort, ...controls } = request;
    this.activeRoutes.set(agent.session, route);
    const at = Date.now();
    this.publishRetryStatus(id, { from, to: route, retry: chain.count });
    const entry = await this.recordHistoryEntry({
      sessionId: id,
      turn,
      step,
      retry: chain.count,
      kind: isSameRoute(from, route) ? 'retry' : 'switch',
      at,
      failedAt,
      waitMs,
      from,
      to: route,
      failure,
      outcome: 'pending',
      resolvedAt: null,
    });
    if (entry?.id) chain.lastHistoryId = entry.id;
    // In DSH >= 0.3.0-rc.4, agent/request rejects route changes after step
    // preparation fixed the model selection; redirect the actual call through
    // the llm/stream waterfall instead while keeping agent/request compatible
    // with older hosts that do not expose agent.model.select().
    if (typeof agent?.model?.select === 'function' && typeof this.ctx.llm?.stream === 'function') {
      if (!isSameRoute(request, route)) {
        this.streamOverrides.set(signal, {
          route,
          sessionId: id,
          expectedProvider: request.provider,
          expectedModel: request.model,
        });
      }
      return request;
    }
    return { ...controls, provider: route.provider, model: route.model, ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}) };
  }
  redirectStream(options, next) {
    const signal = options?.signal;
    if (!signal) return next();
    const override = this.streamOverrides.get(signal);
    if (!override) return next();
    // Guard against hijacking unrelated auxiliary llm/stream calls sharing the turn signal.
    if (options.sessionId !== undefined && String(options.sessionId) !== override.sessionId) return next();
    if (override.expectedProvider && options.provider !== override.expectedProvider) return next();
    if (override.expectedModel && options.model !== override.expectedModel) return next();
    this.streamOverrides.delete(signal);
    const { route } = override;
    const { reasoningEffort: _oldEffort, ...rest } = options;
    const rerouted = {
      ...rest,
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
    };
    return this.ctx.llm.stream(rerouted);
  }
  async recoverRequest({ agent, turn, step, failure, signal }, next) {
    if (signal) this.streamOverrides.delete(signal);
    if (signal.aborted || this.lifetime.signal.aborted) return;
    const id = String(agent.id), table = (await this.domainPromise).table('settings');
    const current = this.settingsFor(table, id);
    if (!current.enabled) return next();
    const failedAt = Date.now();
    const failureInfo = serializeFailure(failure);
    let chain = this.chains.get(agent.session);
    if (!chain || chain.turn !== turn || chain.step !== step) {
      const actual = agent.session.requestHeader()?.config;
      const active = this.activeRoutes.get(agent.session);
      const from = normalizeRoute(active ?? { provider: actual?.provider ?? '', model: actual?.model ?? '', reasoningEffort: actual?.reasoningEffort ?? null });
      const routes = current.pool.length ? current.pool : [{ ...from }];
      // The pool describes the route sequence, so if the failed request was
      // already using one of its entries, retry the *next* entry. Match effort
      // too: the same model with a different strength is a distinct route.
      const activeIndex = current.pool.length ? routes.findIndex((route) => isSameRoute(route, from)) : -1;
      // A selected pool is a retry cycle: the first failure retries the
      // currently selected route (A -> A), then later failures advance A -> B
      // -> C. Do not skip A merely because it already appears in the pool.
      const nextIndex = activeIndex < 0 ? 0 : activeIndex;
      chain = { turn, step, count: 0, routes, nextIndex, from, lastHistoryId: null };
      this.chains.set(agent.session, chain);
    } else {
      const active = this.activeRoutes.get(agent.session);
      const actual = agent.session.requestHeader()?.config;
      chain.from = normalizeRoute(active ?? { provider: actual?.provider ?? '', model: actual?.model ?? '', reasoningEffort: actual?.reasoningEffort ?? null });
      if (chain.lastHistoryId) {
        const previousId = chain.lastHistoryId;
        chain.lastHistoryId = null;
        await this.resolveHistoryEntry(previousId, 'failed', failedAt);
      }
    }
    if (current.maxRetries !== null && chain.count >= current.maxRetries) {
      await this.recordHistoryEntry({
        sessionId: id,
        turn,
        step,
        retry: chain.count,
        kind: 'exhausted',
        at: failedAt,
        failedAt,
        waitMs: 0,
        from: normalizeRoute(chain.from),
        to: null,
        failure: failureInfo,
        outcome: 'failed',
        resolvedAt: failedAt,
      });
      return;
    }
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
    chain.pendingFailure = failureInfo;
    chain.pendingFailedAt = failedAt;
    chain.pendingWaitMs = current.retryIntervalMs;
    chain.nextIndex = (chain.nextIndex + 1) % chain.routes.length;
    chain.count++;
    chain.from = to;
    return { kind: 'retry' };
  }
  onSessionEvent(session, { type }) {
    if (type === 'assistant/message') {
      const chain = this.chains.get(session);
      if (chain?.lastHistoryId) {
        const entryId = chain.lastHistoryId;
        chain.lastHistoryId = null;
        void this.resolveHistoryEntry(entryId, 'succeeded', Date.now());
      }
      return;
    }
    if (type !== 'step/end' && type !== 'turn/end') return;
    const chain = this.chains.get(session);
    if (chain?.lastHistoryId) {
      const entryId = chain.lastHistoryId;
      chain.lastHistoryId = null;
      void this.resolveHistoryEntry(entryId, 'failed', Date.now());
    }
    this.chains.delete(session);
    this.activeRoutes.delete(session);
  }
}
markRemoteMethods(RetryAndSwitchService);

export async function apply(ctx, config) {
  await ctx.plugin(RetryAndSwitchService, config);
}
