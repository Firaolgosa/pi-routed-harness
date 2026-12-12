# Evaluation Results (`RESULTS.md`)

> **Status: no configuration produced a measured result on the held-out tasks.** Configuration A was run once and every trial failed in setup before Pi made a single model call. B and Best could not be run: the Gemini API key is on Google's free tier, which allows 0 requests to `gemini-3.1-pro`, and the OpenRouter account has no credit left (HTTP 402). Every figure below comes from a run file. Nothing is estimated or filled in.

- **Harbor version:** `0.28.0`
- **Agent adapter:** `pi` (`@earendil-works/pi-coding-agent@1.8.0`). `Best` would use `scripts.routed.harbor_routed_pi:RoutedPiAgent`, a subclass of `harbor.agents.installed.pi.Pi`.
- **Held-out ids:** the 5 in [HELDOUT.md](HELDOUT.md).

## Summary

| Configuration | Run? | Passed / Total | Cost / passed task (total) | Cached input | Uncached input | Output | Cache hit rate | Median latency / call | Wall-clock / task | Switches |
|---|---|---|---|---|---|---|---|---|---|---|
| **A** (pinned strong) | Yes: [runs/_attempts/A-1-no-provider-key/](runs/_attempts/A-1-no-provider-key/week1-A/result.json) | **0 / 5**, all 5 errored in setup | n/a, $0 total, no model calls | 0 | 0 | 0 | n/a | n/a, no calls | n/a, setup only | 0 |
| **B** (pinned cheap, `openrouter/deepseek/deepseek-chat-v3-0324`) | **No**: OpenRouter account out of credit | not run | not run | not run | not run | not run | not run | not run | not run | not run |
| **Best** (`@firaolgosa/pi-routed-harness`, heuristic engine) | **No**: needs both providers above | not run | not run | not run | not run | not run | not run | not run | not run | not run |

The A attempt ran on 2026-12-12 from 08:19 to 11:42 UTC under policy `1.0.0`, with A pinned to `google/gemini-2.5-pro`. Its figures come from `runs/_attempts/A-1-no-provider-key/week1-A/result.json`, which reports `n_input_tokens: 0`, `n_output_tokens: 0`, `n_cache_tokens: 0` and `cost_usd: null`.

## Per task

| Held-out id | A | B | Best |
|---|---|---|---|
| `nesquena__hermes-webui-330_interface` | errored: Pi exited, `No API key found for google` (reward 0, 0 tokens) | not run | not run |
| `pyinfra-dev__pyinfra-1679_interface` | errored: Pi exited, `No API key found for google` (reward 0, 0 tokens) | not run | not run |
| `copier-org__copier-2646` | errored: Pi exited, `No API key found for google` (reward 0, 0 tokens) | not run | not run |
| `olofk__fusesoc-776_interface` | errored: Pi exited, `No API key found for google` (reward 0, 0 tokens) | not run | not run |
| `sigma67__ytmusicapi-909_interface` | errored: task image download cut off (`short read ... unexpected EOF`); the agent never started (no reward) | not run | not run |

Evidence for each A row: `runs/_attempts/A-1-no-provider-key/week1-A/<trial>/agent/pi.txt` and `exception.txt`.

**Why A failed, and what was fixed:**
- **Missing key in the container.** Harbor forwards a provider key only for model names LiteLLM recognises, and it does not recognise `google/...`. `scripts/routed/run_harbor.sh` now passes each configuration's keys explicitly (commit `32e64a8`).
- **Model no longer available.** `gemini-2.5-pro` was later found to return `404 ... no longer available to new users`, so policy `1.1.0` uses `google/gemini-3.1-pro-preview`. A rerun was then blocked by the two billing limits above.

## Where Best did worse than A

There is no evidence either way, because neither Best nor a working A produced a result. This report makes no claim that routing saves money or keeps the pass rate on these tasks.

## What did run on the held-out tasks: offline turn-0 routing (not a Best run)

[scripts/routed/offline_turn0.ts](scripts/routed/offline_turn0.ts) passes each held-out task's real issue text through the plugin's real `RoutedHarnessController` (heuristic engine, policy `1.1.0`), the same way `before_agent_start` does on turn 0. It makes no model call. The decision records are in [traces/offline-turn0/](traces/offline-turn0/). They show what the router would choose first, not how a task went.

| Held-out id | Prefix estimate (tokens) | Engine says | Rule fired | Chosen | Stay estimate (A's model, cold) | Switch estimate |
|---|---|---|---|---|---|---|
| `nesquena__hermes-webui-330_interface` | 8,127 | cheap / low (0.65) | `engine.heuristic` | `deepseek-chat-v3-0324`, low | $0.0235 | $0.0026 |
| `pyinfra-dev__pyinfra-1679_interface` | 8,740 | cheap / low (0.76) | `engine.heuristic` | `deepseek-chat-v3-0324`, low | $0.0247 | $0.0028 |
| `copier-org__copier-2646` | 8,242 | cheap / low (0.65) | `engine.heuristic` | `deepseek-chat-v3-0324`, low | $0.0237 | $0.0027 |
| `olofk__fusesoc-776_interface` | 8,497 | cheap / low (0.76) | `engine.heuristic` | `deepseek-chat-v3-0324`, low | $0.0242 | $0.0027 |
| `sigma67__ytmusicapi-909_interface` | 8,621 | cheap / low (0.76) | `engine.heuristic` | `deepseek-chat-v3-0324`, low | $0.0244 | $0.0028 |

**How a figure is computed (copier):** the prefix estimate is the plugin's fallback, `ceil(968 chars / 4) + 8000 = 8,242`. Staying on Gemini cold costs `8,242 × $2.00/M + 600 expected output × $12.00/M = $0.0237`. Switching to DeepSeek costs `8,242 × $0.25/M + 600 × $1.00/M = $0.0027`. No held-out issue names a sensitive path, so no floor applied.

To reproduce: `node --experimental-strip-types scripts/routed/offline_turn0.ts`.
