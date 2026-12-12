# Evaluation Results (`RESULTS.md`)

> **Status: no configuration produced a measured result on the held-out tasks.** Configuration A was run twice, and every trial failed before Pi made a single model call. B and Best were not run before the deadline. Every figure below comes from a run file. Nothing is estimated or filled in.

- **Harbor version:** `0.28.0`
- **Agent adapter:** `pi` (`@earendil-works/pi-coding-agent@1.8.0`). `Best` would use `scripts.routed.harbor_routed_pi:RoutedPiAgent`, a subclass of `harbor.agents.installed.pi.Pi`.
- **Held-out ids:** the 5 in [HELDOUT.md](HELDOUT.md).
- **Policy at submission:** `1.2.0`: strong `google/gemini-3.8-flash`, cheap `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (see [POLICY.md](POLICY.md) for why the pool changed twice).

## Summary

| Configuration | Run? | Passed / Total | Cost / passed task (total) | Cached input | Uncached input | Output | Cache hit rate | Median latency / call | Wall-clock / task | Switches |
|---|---|---|---|---|---|---|---|---|---|---|
| **A** (pinned strong) | Yes, twice: [attempt 1](runs/_attempts/A-1-no-provider-key/week1-A/result.json), [attempt 2](runs/_attempts/A-2-free-tier-agent-setup/week1-A/result.json) | **0 / 5** both times, all trials errored before the first model call | n/a, $0 total | 0 | 0 | 0 | n/a | n/a, no calls | n/a, setup only | 0 |
| **B** (pinned cheap) | **No**: not reached before the deadline | not run | not run | not run | not run | not run | not run | not run | not run | not run |
| **Best** (`@firaolgosa/pi-routed-harness`, heuristic engine) | **No**: not reached before the deadline | not run | not run | not run | not run | not run | not run | not run | not run | not run |

## The two A attempts

| | Attempt 1 | Attempt 2 |
|---|---|---|
| When (UTC, 2026-12-12) | 08:19 to 11:42 | 18:19 to 18:55 |
| Policy / A's model | `1.0.0` / `google/gemini-2.5-pro` | `1.2.0` / `google/gemini-3.8-flash` |
| Tokens reported | 0 in, 0 out, 0 cached | none (no agent ran) |
| Root cause | No Gemini key reached the container: Harbor forwards keys only for model names LiteLLM recognises, and `google/...` is not one. Fixed in commit `32e64a8`. | Harbor installs nvm, Node and Pi inside every task container. Over a slow connection that hit the 360 s agent-setup limit or failed to download. Commit after this run raises the limit 4× and retries setup and network errors once. |

## Per task

| Held-out id | A, attempt 1 | A, attempt 2 | B | Best |
|---|---|---|---|---|
| `nesquena__hermes-webui-330_interface` | Pi exited: `No API key found for google` (reward 0, 0 tokens) | `NetworkConnectionError` installing nvm (no reward) | not run | not run |
| `pyinfra-dev__pyinfra-1679_interface` | Pi exited: `No API key found for google` (reward 0, 0 tokens) | `AgentSetupTimeoutError` after 360 s (no reward) | not run | not run |
| `copier-org__copier-2646` | Pi exited: `No API key found for google` (reward 0, 0 tokens) | `AgentSetupTimeoutError` after 360 s (no reward) | not run | not run |
| `olofk__fusesoc-776_interface` | Pi exited: `No API key found for google` (reward 0, 0 tokens) | nvm/Node install failed, exit 1 (no reward) | not run | not run |
| `sigma67__ytmusicapi-909_interface` | task image download cut off (`unexpected EOF`); agent never started | `uv` download in the task image build failed (`HTTP/2 ... PROTOCOL_ERROR`) | not run | not run |

Evidence for each cell: `runs/_attempts/<attempt>/week1-A/<trial>/result.json`, plus `exception.txt` and, for attempt 1, `agent/pi.txt`.

## Where Best did worse than A

There is no evidence either way, because neither Best nor a working A produced a result. This report makes no claim that routing saves money or keeps the pass rate on these tasks.

## What did run on the held-out tasks: offline turn-0 routing (not a Best run)

[scripts/routed/offline_turn0.ts](scripts/routed/offline_turn0.ts) passes each held-out task's real issue text through the plugin's real `RoutedHarnessController` (heuristic engine, policy `1.2.0`), the same way `before_agent_start` does on turn 0. It makes no model call. The decision records are in [traces/offline-turn0/](traces/offline-turn0/). They show what the router would choose first, not how a task went.

| Held-out id | Prefix estimate (tokens) | Engine says | Rule fired | Chosen | Stay estimate (`gemini-3.8-flash`, cold) | Switch estimate (Nemotron `:free`) |
|---|---|---|---|---|---|---|
| `nesquena__hermes-webui-330_interface` | 8,127 | cheap / low (0.65) | `engine.heuristic` | Nemotron `:free`, low | $0.00835 | $0 |
| `pyinfra-dev__pyinfra-1679_interface` | 8,740 | cheap / low (0.76) | `engine.heuristic` | Nemotron `:free`, low | $0.00881 | $0 |
| `copier-org__copier-2646` | 8,242 | cheap / low (0.65) | `engine.heuristic` | Nemotron `:free`, low | $0.00843 | $0 |
| `olofk__fusesoc-776_interface` | 8,497 | cheap / low (0.76) | `engine.heuristic` | Nemotron `:free`, low | $0.00862 | $0 |
| `sigma67__ytmusicapi-909_interface` | 8,621 | cheap / low (0.76) | `engine.heuristic` | Nemotron `:free`, low | $0.00872 | $0 |

**How a figure is computed (copier):** the prefix estimate is the plugin's fallback, `ceil(968 chars / 4) + 8000 = 8,242`. Staying on Gemini Flash cold costs `8,242 × $0.75/M + 600 expected output × $3.75/M = $0.00843` at list price. Switching to the free model costs `$0`. No held-out issue names a sensitive path, so no floor applied.

To reproduce: `node --experimental-strip-types scripts/routed/offline_turn0.ts`.
