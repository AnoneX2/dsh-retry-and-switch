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
const value = (typeSymbol, schema, description) => ({ mode: 'strict', typeSymbol, create: () => schema, description });
const string = value('dsh-retry-and-switch#string', z.string(), 'String value.');
const settingValue = value('dsh-retry-and-switch#SessionRecoverySettings', setting, 'Per-session recovery settings.');
const catalogValue = value('dsh-retry-and-switch#ModelCatalog', catalog, 'All available models and reasoning strengths.');
const retryStatus = z.object({
  events: z.array(z.object({ seq: z.number().int().nonnegative(), text: z.string(), at: z.number().int().nonnegative() }).strict()),
  latestSeq: z.number().int().nonnegative(),
}).strict();
const retryStatusValue = value('dsh-retry-and-switch#RetryStatus', retryStatus, 'Transient, session-scoped retry notifications.');
const cursor = value('dsh-retry-and-switch#RetryStatusCursor', z.number().int().nonnegative(), 'Last observed retry notification sequence.');
export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: 'dsh-retry-and-switch',
  methods: {
    'sessionRecovery/get': {
      service: 'sessionRecovery', description: 'Read per-session recovery configuration.',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'sessionId', source: 'json', codec: string, strictCodec: string }],
      result: settingValue,
    },
    'sessionRecovery/set': {
      service: 'sessionRecovery', description: 'Persist per-session recovery configuration.',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'sessionId', source: 'json', codec: string, strictCodec: string },
        { name: 'settings', source: 'json', codec: settingValue, strictCodec: settingValue },
      ],
      result: settingValue,
    },
    'sessionRecovery/catalog': {
      service: 'sessionRecovery', description: 'Read the currently available provider/model catalog.',
      invocation: { kind: 'direct' }, parameters: [], result: catalogValue,
    },
    'sessionRecovery/retryStatus': {
      service: 'sessionRecovery', description: 'Read transient retry notifications for a live Session.',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'sessionId', source: 'json', codec: string, strictCodec: string },
        { name: 'after', source: 'json', codec: cursor, strictCodec: cursor },
      ],
      result: retryStatusValue,
    },
  },
}, z);
export default TYPERT_REMOTE;
