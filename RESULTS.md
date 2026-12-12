# Evaluation Results (`RESULTS.md`)

> **Status:** Configuration A has one completed run, [runs/A/week1-A/](runs/A/week1-A/result.json): **0 of 5 passed.** Every task was cut short by Google's free-tier limit of **5 requests per minute** for `gemini-3.8-flash` (HTTP 429), so this measures the quota more than the model. B and Best were not run before the deadline. Every figure below comes from a run file. Nothing is estimated or filled in.

- **Harbor version:** `0.28.0`
- **Agent adapter:** `pi` (`@earendil-works/pi-coding-agent@1.8.0`). `Best` would use `scripts.routed.harbor_routed_pi:RoutedPiAgent`, a subclass of `harbor.agents.installed.pi.Pi`.
- **Held-out ids:** the 5 in [HELDOUT.md](HELDOUT.md).
- **Policy at submission:** `1.2.0`: strong `google/gemini-3.8-flash`, cheap `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (see [POLICY.md](POLICY.md) for why the pool changed twice).

## Summary

| Configuration | Run? | Passed / Total | Cost / passed task (total) | Cached input | Uncached input | Output | Cache hit rate | Median latency / call | Wall-clock / task | Switches |
|---|---|---|---|---|---|---|---|---|---|---|
| **A** (pinned `google/gemini-3.8-flash`) | Yes: [runs/A/week1-A](runs/A/week1-A/result.json) (attempt 3; 2 earlier attempts in `runs/_attempts/`) | **0 / 5** (every task stopped by free-tier 429s) | n/a, no task passed (total **$0.0411** at list price, billed $0) | 7,150 | 43,806 | 2,049 | **14.0%** (7,150 / 50,956) | not extracted | median **89 s** (agent time) | 0 |
| **B** (pinned cheap) | **No**: not reached before the deadline | not run | not run | not run | not run | not run | not run | not run | not run | not run |
| **Best** (`@firaolgosa/pi-routed-harness`, heuristic engine) | **No**: not reached before the deadline | not run | not run | not run | not run | not run | not run | not run | not run | not run |

## The A attempts

| | Attempt 1 | Attempt 2 | Attempt 3 (reported) |
|---|---|---|---|
| When (UTC, 2026-12-12) | 08:19 to 11:42 | 18:19 to 18:55 | 19:01 to 19:25, 3 tasks in parallel |
| Policy / A's model | `1.0.0` / `google/gemini-2.5-pro` | `1.2.0` / `google/gemini-3.8-flash` | `1.2.0` / `google/gemini-3.8-flash` |
| Tokens reported | 0 in, 0 out, 0 cached | none (no agent ran) | 50,956 in (7,150 cached), 2,049 out |
| Root cause | No Gemini key reached the container: Harbor forwards keys only for model names LiteLLM recognises, and `google/...` is not one. Fixed in commit `32e64a8`. | Harbor installs nvm, Node and Pi inside every task container. Over a slow connection that hit the 360 s agent-setup limit or failed to download. Commit after this run raises the limit 4× and retries setup and network errors once. | Pi ran 3 to 9 tool-using turns per task, then each task ended on `429 RESOURCE_EXHAUSTED` (`generate_content_free_tier_requests, limit: 5`). Running 3 tasks at once made the limit easier to hit. |

## Per task

| Held-out id | **A (reported, attempt 3)** | A, attempt 1 | A, attempt 2 | B | Best |
|---|---|---|---|---|---|
| `nesquena__hermes-webui-330_interface` | fail (reward 0; tests 4 failed, 4 passed); 16,567 in / 3,120 cached / 404 out; $0.0118; 168 s; stopped by 429 | Pi exited: `No API key found for google` (reward 0, 0 tokens) | `NetworkConnectionError` installing nvm (no reward) | not run | not run |
| `pyinfra-dev__pyinfra-1679_interface` | fail (reward 0); 8,202 in / 1,352 cached / 392 out; $0.0067; 89 s; stopped by 429 | Pi exited: `No API key found for google` (reward 0, 0 tokens) | `AgentSetupTimeoutError` after 360 s (no reward) | not run | not run |
| `copier-org__copier-2646` | fail (reward 0); 7,726 in / 0 cached / 379 out; $0.0072; 93 s; stopped by 429 | Pi exited: `No API key found for google` (reward 0, 0 tokens) | `AgentSetupTimeoutError` after 360 s (no reward) | not run | not run |
| `olofk__fusesoc-776_interface` | fail (reward 0); 16,509 in / 2,678 cached / 678 out; $0.0131; 79 s; stopped by 429 | Pi exited: `No API key found for google` (reward 0, 0 tokens) | nvm/Node install failed, exit 1 (no reward) | not run | not run |
| `sigma67__ytmusicapi-909_interface` | fail (reward 0); 1,952 in / 0 cached / 196 out; $0.0022; 84 s; stopped by 429 | task image download cut off (`unexpected EOF`); agent never started | `uv` download in the task image build failed (`HTTP/2 ... PROTOCOL_ERROR`) | not run | not run |

Evidence: attempt 3 in `runs/A/week1-A/<trial>/` (`result.json`, `agent/pi.txt` with the 429 messages, `verifier/test-stdout.txt`); earlier attempts in `runs/_attempts/`.

**How a figure is computed:** Harbor's input count includes cached tokens, so uncached = 50,956 − 7,150 = 43,806, and cache hit rate = 7,150 / 50,956 = 14.0%. Cost is Pi's figure at list price; for nesquena it is (16,567 − 3,120) × $0.75/M + 3,120 × $0.075/M + 404 × $3.75/M = $0.01183. The run was billed $0 on the free tier. Median latency per call was not extracted.

## Where Best did worse than A

There is no evidence either way: Best was not run, and A passed nothing because the free tier stopped every task. This report makes no claim that routing saves money or keeps the pass rate on these tasks.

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

## Estimates against provider-reported usage (first call of each task)

The offline turn-0 estimate (strong model, cold) set against what Gemini reported for the **same task's first call** in A's run (`runs/A/week1-A/<trial>/agent/pi.txt`, first assistant message `usage`):

| Held-out id | Estimated prompt tokens | Reported input tokens | Estimated cost | Reported cost (Pi, list price) | Estimate ÷ reported |
|---|---|---|---|---|---|
| `copier-org__copier-2646` | 8,242 | 1,553 (out 226) | $0.00843 | $0.00201 | 4.2× |
| `nesquena__hermes-webui-330_interface` | 8,127 | 1,990 (out 205) | $0.00835 | $0.00226 | 3.7× |
| `olofk__fusesoc-776_interface` | 8,497 | 1,752 (out 385) | $0.00862 | $0.00276 | 3.1× |
| `pyinfra-dev__pyinfra-1679_interface` | 8,740 | 2,186 (out 246) | $0.00881 | $0.00256 | 3.4× |
| `sigma67__ytmusicapi-909_interface` | 8,621 | 1,952 (out 196) | $0.00872 | $0.00220 | 4.0× |

**The drift, explained:** the turn-0 estimate is 3.1× to 4.2× the reported cost. Almost all of it is the prompt-size fallback in `estimateContextTokens()` (`src/index.ts`), `promptChars / 4 + 8000`: the flat 8,000 tokens assumed for Pi's system prompt and tools is about 6,500 too many, since the reported first-call inputs are 1.5K to 2.2K tokens in total. The expected output of 600 tokens (`DEFAULT_EXPECTED_OUTPUT_TOKENS`, `src/estimator.ts`) is also high against the 196 to 385 reported. From the second call on, the plugin uses Pi's reported context size (`ctx.getContextUsage()`) instead of the fallback, so this drift applies to turn 0 only. Lowering the constant to about 1,500 would fit these five tasks. That is listed in KNOWN_GAPS.md as not yet done.

**When a switch pays (policy 1.2.0, numbers):** `estimateStayVsSwitch()` (`src/estimator.ts`) computes `amortizesWithinCalls = ceil((switch − stay) / (steady-state stay − steady-state target))`. A switch down to the free model is never dearer than staying, so it returns 1: it pays on the first call. A switch back up to Gemini never saves per call, so it returns null and `no_switch.warm_cache_protection` blocks it unless a step-up or floor fires; that return costs `P × $0.75/M` cold instead of `P × $0.075/M` warm, $0.045 against $0.0045 at P = 60,000. Round-trip arithmetic (ours, not a code output): leaving warm Gemini for the free model and coming back pays off once the free model has handled **6 calls** at P = 60,000 ($0.0405 extra on return ÷ $0.00675 saved per strong call avoided).
