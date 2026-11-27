# DSH Retry & Model Switch

Per-session automatic retry and model failover for DeepSeek Harness (DSH). Retry transient model-request failures using the current route or an ordered pool of provider/model/reasoning-effort routes.

> This plugin handles model-request failures while the Host is running. It does not recover a crashed Host, retry tool failures, or override a user cancellation.

## Features

- Enable or disable recovery independently for each live Session.
- Configure retry interval (default: 3000 ms) and maximum retries (default: unlimited; `0` disables retries).
- With an empty model pool, retry the exact failed provider/model and preserve its reasoning effort.
- With a selected pool, a route consists of provider, model, and reasoning effort. If the failed route matches pool entry A, retry A first, then proceed B → C → A. If it matches no pool entry, start at A.
- Select models from the current DSH provider catalog and choose each model's advertised reasoning strength; provider default is available.
- Show retry progress as a short-lived UI toast. Toasts are UI-only: they do not append conversation messages, alter model context, or persist in Session logs.
- Refresh the model catalog on provider/credential changes; confirmed removed models are pruned from that Session's pool.

Settings persist per Session in DSH's storage-domain service. Retry status is held briefly in Host memory and expires; restarting the Host clears it. Retry chains reset when a step or turn ends.

## Install

```sh
dsh plugin --profile web add dsh-retry-and-switch
```

The package declares a DSH bundle and Web Client entry. If using a profile directly, add `dsh-retry-and-switch` to `dsh.profile.bundles` in profile order. A release should be compatible with DSH 0.2.1-rc.2 or newer within the 0.2.x line (see `engines.dsh`).

## Use

Open a conversation Session and use the circular-arrow control in the header utilities. Configure the retry switch, delay, optional cap, and optional model pool. If the pool is empty, retries stay on the current route. If the pool is non-empty, the displayed order is the retry order.

The status toast is deliberately not part of the transcript. It is a transient progress hint and may be missed if the browser is disconnected or the Host is restarted. Existing historical command rows or notices written by earlier plugin versions are not removed by this plugin; they remain ordinary Session history.

## How it works

### Host

`index.js` contributes a Cordis plugin service named `sessionRecovery` and a versioned `session_recovery` storage domain. It reads the DSH provider/model catalog through the injected `llm` service and exposes four typed Remote operations: `get`, `set`, `catalog`, and `retryStatus`.

Two request hooks implement failover:

1. On `agent/request-error`, if enabled and not cancelled, the service waits for the configured interval, checks the retry cap, selects the next route, and returns `{ kind: 'retry' }` to the agent loop.
2. On the following `agent/request`, it applies the pending provider/model/effort. Only after that route is applied does it publish an in-memory retry-status event.

The chain and active route are tracked per live Session. `step/end` and `turn/end` clear the chain. Disabling recovery aborts a pending wait. The retry status endpoint is scoped to the live Session, keeps a bounded recent buffer, and expires old events; it is not a storage-domain table or a Session event.

### Client

`client.js` mounts an inline Remote descriptor because a classic Web bundle can only `require` platform module-table seeds; a Node-exported package subpath is not automatically available in the browser module table. The session header control reads/writes settings and polls only the selected live Session's retry-status cursor. A `shell.overlay` slot renders transient toast UI; no transcript/message or slash-command API is used.

`remote.js` is the Node-side typed Remote contribution used for contract checks and external consumers. Tests assert that its descriptors match the inline browser descriptors.

### Data and privacy

- Persistent data: per-session enabled state, ordered model pool, retry interval, and retry cap, held in the DSH storage domain.
- Ephemeral data: recent retry status text and timestamps in Host memory, bounded to 32 events per Session and expiring after 10 minutes.
- No API keys, credentials, prompts, model responses, or provider errors are copied into status events.
- Toast text includes model identifiers and reasoning-effort labels to explain routing progress. It is UI-only, not model context or Session history.
- The model catalog is queried from DSH's configured adapters and is not copied to external services by this plugin.

## Development

Requirements: Node.js supported by the installed DSH release and an installed DSH 0.2.1-rc.2-compatible dependency set.

```sh
npm test
node --check index.js
node --check client.js
node --check remote.js
```

The runtime tests use a real DSH `Session` object for the no-transcript-write assertions and fake only the Host services around it. They do not modify user session files or require a running Host. Test dependencies are listed in `devDependencies`.

For manual integration testing, use a disposable DSH profile and a reviewed local package copy. A local plugin install changes that profile and may execute package code. Do not test by editing or restoring existing Session logs.

## Release and DSH Market listing

1. Confirm the GitHub repository URL and package owner, add repository metadata to `package.json`, and commit this package in its own repository.
2. Run `npm test`, inspect `npm pack --dry-run`, and verify the packed files include the bundle patch, runtime and client entries, Remote contract, icon, locales, and README. Do not publish while the manifest still has a local/private name.
3. Publish a versioned npm package or pin a reviewed GitHub commit as the install source.
4. To appear in the DSH community market, submit an entry to the community catalog/index. DSH Market consumes a user-configured static JSON index (format 1); it is separate from the npm package and from this repository. The catalog entry's install source is authoritative; its `repository` is display metadata. Start from [`market-index-entry.example.json`](market-index-entry.example.json), replace every placeholder, set a real Unix-seconds publication timestamp, and follow the index maintainer's current contribution instructions/schema. Do not use unrelated legacy CPA registry formats.

Before the first public release, add the chosen GitHub repository URL and maintainer contact/author in `package.json`. No package or market index is published by these instructions.

## Compatibility and support

The `engines.dsh` field is a declared compatibility range; DSH readers may treat this as display metadata rather than enforce it. Runtime integration depends on DSH's Cordis, storage-domain, LLM catalog, Session, and Typert Remote APIs. Report issues with the DSH version, plugin version, and relevant sanitized error message; do not attach credentials, session logs, or conversation content.
