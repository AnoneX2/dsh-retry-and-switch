# DSH Retry & Switch

Per-session automatic retries and model switching for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Keep retrying the current route or rotate through an ordered pool of providers, models, and reasoning strengths.

[简体中文](README.zh.md)

## Install

```sh
dsh plugin --profile web add dsh-retry-and-switch
```

[View on npm](https://www.npmjs.com/package/dsh-retry-and-switch) · [Source code](https://github.com/AnoneX2/dsh-retry-and-switch) · [DSH plugin catalog](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)

## Features

- Enable or disable retries independently for each conversation session.
- Configure the delay between attempts (default: 3 seconds) and an optional retry limit (blank means unlimited).
- With an empty model pool, retry the session's current provider, model, and reasoning strength.
- Add models from configured providers to an ordered pool. Each entry can use the model's advertised reasoning strength or the provider default.
- View a dedicated **Retry History** page from the left sidebar (or via the "Retry history" button in the session popover / toast) to inspect exact timestamps, failure codes/HTTP statuses/error messages, model transitions (`from → to`), retry outcomes, and filter by session or event type.
- Also shows brief on-screen toast notices when retries happen. Neither notices nor history are added to the conversation or affect model context.

## Configure

Open a conversation and select the circular-arrow control in the session header. Enable Retry & Switch, set the delay and optional retry limit, and optionally select models for the pool. The checked models are tried in the order shown. A route is the combination of provider, model, and reasoning strength.

When the pool is empty, each failed request retries the exact route that failed. With a configured pool, if the failed route matches entry A, the first retry uses A again, then advances through B, C, and wraps to A. If the failed route is not in the pool, retries start at the first entry.

## Data and limitations

- Settings and retry history (up to 500 most recent entries) are stored in DSH plugin storage; history writes are fail-open so storage issues never block retries.
- Retry notices and history are out-of-band; they are not user messages, model context, or session transcript events.
- Failure messages persisted in history are automatically sanitized to redact credentials, API keys, auth headers, and sensitive URL query parameters.
- The New Session pre-send control (`conversation.hero.options`) appears on DSH `>=0.2.2`; on `0.2.1`, the session header control activates as soon as a conversation starts.
- The model catalog comes from providers configured in DSH. The plugin does not copy credentials, prompts, or model responses into notices.
- Retry & Switch handles transient model-request failures while DSH is running. It does not recover a crashed Host, retry tool failures, or override cancellation. Retry chains reset when a step or turn ends.

## Troubleshooting

If the control is missing or unavailable, make sure the plugin is enabled in the active DSH profile and check the Host startup log for import or activation errors. After installing or updating, refresh the page; Host-side changes may require your usual DSH restart procedure.

When reporting a problem, include your DSH and plugin versions plus a sanitized error message. Do not attach credentials, session logs, or private conversation content.
