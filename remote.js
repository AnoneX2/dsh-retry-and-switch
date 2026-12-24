import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import { z } from 'zod';

const setting = z.object({
  enabled: z.boolean(),
  pool: z.array(z.object({
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string().nullable().optional(),
  }).strict()),
  retryIntervalMs: z.number().int().nonnegative(),
  maxRetries: z.number().int().nonnegative().nullable(),
}).strict();
const catalog = z.array(z.object({
  provider: z.string(), providerName: z.string(),
  models: z.array(z.object({
    provider: z.string(), model: z.string(), name: z.string(),
    reasoningEfforts: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
    defaultEffort: z.string().nullable(),
  }).strict()),
  error: z.string().optional(),
}).strict());
const historyRoute = z.object({
  provider: z.string(),
  model: z.string(),
  reasoningEffort: z.string().nullable().optional(),
}).strict();
const failureInfo = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  status: z.number().int().optional(),
  providerRetryAfterMs: z.number().int().nonnegative().optional(),
  requestId: z.string().optional(),
}).strict();
const historyEntry = z.object({
  id: z.string().min(1),
  seq: z.number().int().nonnegative(),
  sessionId: z.string().min(1),
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  retry: z.number().int().nonnegative(),
  kind: z.enum(['retry', 'switch', 'exhausted']),
  at: z.number().int().nonnegative(),
  failedAt: z.number().int().nonnegative(),
  waitMs: z.number().int().nonnegative(),
  from: historyRoute,
  to: historyRoute.nullable(),
  failure: failureInfo,
  outcome: z.enum(['pending', 'succeeded', 'failed']).optional(),
  resolvedAt: z.number().int().nonnegative().nullable().optional(),
}).strict();
const historyFilter = z.object({
  sessionId: z.string().min(1).nullable().optional(),
  kind: z.enum(['all', 'retry', 'switch', 'exhausted']).optional(),
  limit: z.number().int().min(1).max(500).optional(),
}).strict();
const historyResult = z.object({
  entries: z.array(historyEntry),
  total: z.number().int().nonnegative(),
  summary: z.object({
    total: z.number().int().nonnegative(),
    retry: z.number().int().nonnegative(),
    switch: z.number().int().nonnegative(),
    exhausted: z.number().int().nonnegative(),
    sessions: z.array(z.object({
      sessionId: z.string().min(1),
      count: z.number().int().nonnegative(),
      retry: z.number().int().nonnegative(),
      switch: z.number().int().nonnegative(),
      exhausted: z.number().int().nonnegative(),
      lastAt: z.number().int().nonnegative(),
    }).strict()),
  }).strict(),
}).strict();
const clearHistoryResult = z.object({
  cleared: z.number().int().nonnegative(),
}).strict();
const value = (typeSymbol, schema, description) => ({ mode: 'strict', typeSymbol, create: () => schema, description });
const string = value('dsh-retry-and-switch#string', z.string(), 'String value.');
const nullableSessionId = value('dsh-retry-and-switch#NullableSessionId', z.string().min(1).nullable(), 'Target session id or null for all sessions.');
const settingValue = value('dsh-retry-and-switch#RetryAndSwitchSettings', setting, 'Per-session Retry & Switch settings.');
const catalogValue = value('dsh-retry-and-switch#ModelCatalog', catalog, 'All available models and reasoning strengths.');
const retryStatus = z.object({
  events: z.array(z.object({ seq: z.number().int().nonnegative(), text: z.string(), at: z.number().int().nonnegative() }).strict()),
  latestSeq: z.number().int().nonnegative(),
}).strict();
const retryStatusValue = value('dsh-retry-and-switch#RetryStatus', retryStatus, 'Transient, session-scoped retry notifications.');
const cursor = value('dsh-retry-and-switch#RetryStatusCursor', z.number().int().nonnegative(), 'Last observed retry notification sequence.');
const historyFilterValue = value('dsh-retry-and-switch#RetryHistoryFilter', historyFilter, 'Optional filters for querying retry history.');
const historyResultValue = value('dsh-retry-and-switch#RetryHistoryResult', historyResult, 'Persisted retry and model-switch history entries and summary counts.');
const clearHistoryResultValue = value('dsh-retry-and-switch#ClearHistoryResult', clearHistoryResult, 'Result of clearing stored retry history.');
export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: 'dsh-retry-and-switch',
  methods: {
    'retryAndSwitch/get': {
      service: 'retryAndSwitch', description: 'Read per-session Retry & Switch settings.',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'sessionId', source: 'json', codec: string, strictCodec: string }],
      result: settingValue,
    },
    'retryAndSwitch/set': {
      service: 'retryAndSwitch', description: 'Persist per-session Retry & Switch settings.',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'sessionId', source: 'json', codec: string, strictCodec: string },
        { name: 'settings', source: 'json', codec: settingValue, strictCodec: settingValue },
      ],
      result: settingValue,
    },
    'retryAndSwitch/catalog': {
      service: 'retryAndSwitch', description: 'Read the currently available provider/model catalog.',
      invocation: { kind: 'direct' }, parameters: [], result: catalogValue,
    },
    'retryAndSwitch/retryStatus': {
      service: 'retryAndSwitch', description: 'Read transient retry notifications for a live Session.',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'sessionId', source: 'json', codec: string, strictCodec: string },
        { name: 'after', source: 'json', codec: cursor, strictCodec: cursor },
      ],
      result: retryStatusValue,
    },
    'retryAndSwitch/history': {
      service: 'retryAndSwitch', description: 'Read persisted retry and model-switch history records.',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'filter', source: 'json', codec: historyFilterValue, strictCodec: historyFilterValue },
      ],
      result: historyResultValue,
    },
    'retryAndSwitch/clearHistory': {
      service: 'retryAndSwitch', description: 'Clear persisted retry history for one session or all sessions.',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'sessionId', source: 'json', codec: nullableSessionId, strictCodec: nullableSessionId },
      ],
      result: clearHistoryResultValue,
    },
  },
}, z);
export default TYPERT_REMOTE;
