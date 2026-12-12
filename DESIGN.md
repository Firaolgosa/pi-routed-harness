# Routed Harness Architecture & Design (`DESIGN.md`)

**Platform Baseline:** `@earendil-works/pi-coding-agent` `v1.8.0` (package `@firaolgosa/pi-routed-harness`)  
**Policy Spec:** [policy/policy.yaml](policy/policy.yaml) (`v1.1.0`)

---

## 1. Separation of Engines and Policy

Routing advice and routing governance are strictly decoupled behind a single interface in [src/engines/interface.ts](src/engines/interface.ts):

```ts
export interface DecisionEngine {
  readonly id: "heuristic" | "hosted-llm";
  suggest(signals: SessionSignals, ctx: EngineContext): Promise<EngineSuggestion>;
}
```

Both engines consume identical `SessionSignals` (turn index, prefix tokens, tool errors, failing test commands, repeated 40-line region edits, stagnant turns, compaction flag, cumulative cost, prompt/touched paths) and return `{ suggestedTier, suggestedEffort, confidence, reason, latencyMs }`:

1. **`HeuristicFeatureEngine` ([src/engines/heuristic.ts](src/engines/heuristic.ts)):** Zero-LLM weighted logistic scorer calibrated on session signals (`failedTestCommands`, `consecutiveToolErrors`, `repeatedSameRegionEdits`, `turnsWithoutProgress`, `consecutivePassingChecks`, `level`, and prompt complexity cues). Deterministic, `< 1 ms` latency, no external network calls.
2. **`HostedLlmEngine` ([src/engines/hosted-llm.ts](src/engines/hosted-llm.ts)):** Calls a small hosted classifier—first trying Pi's native `ctx.modelRegistry.classify()` (`openrouter/typesafe/jev-1.13`), then OpenRouter (`google/gemini-2.5-flash`) or Google AI Studio (`gemini-2.5-flash`) JSON classification with a `2,500 ms` abort timeout and transparent fallback tracking (`fallbackUsed: true`) on timeout/429.

Engines are swappable at startup (`--router-engine`, `PI_ROUTER_ENGINE`) or live (`/route engine <id>`) with zero changes to `policy/policy.yaml`. `evaluatePolicy()` in [src/policy.ts](src/policy.ts) always runs *after* `engine.suggest()` to enforce sensitive-path floors (`payments/`, `auth/`, etc.), budget ceilings, step-up triggers, cooldowns, and warm-cache protection.

---

## 2. Two Levels of Routing & Context Visibility

| Level | Trigger / Mechanism | Context Sent to Model | Switch Cache Impact |
|---|---|---|---|
| **Level 1: Per-turn** | `before_agent_start` (turn 0), `turn_start` (turns `1..N`), or `registerVirtualModel` (`router/auto`) | Full Pi canonical session projection (`system + history + tool declarations`). Plugin **never** edits `before_provider_request`. | Warm on stay (`cacheRead`); cold prefix write on target model switch (`cacheWrite`). |
| **Level 2: Sub-task** | Registered `routed_subtask` tool ([src/subtask.ts](src/subtask.ts)) spawning `pi --mode json --no-session` | Written spec only (`goal`, `target_files`, `constraints`, `acceptance_check`), typically `~1.2k–2k` tokens. Parent history stays isolated. | **Zero parent cache penalty** (`level: "subtask"` starts cold in its own context; cheap model needs no large prefix). |

Sub-task usage is attributed back to the parent session via `pi.appendUsage()` and logged to the same JSONL decision trace.

---

## 3. Switch-Cost Model & What Each Switch Loses

Before committing any model or effort change, `estimateStayVsSwitch()` ([src/estimator.ts](src/estimator.ts)) prices the upcoming call on both `stay` and `switch`:

- **Stay:** `cachedReused * cacheReadRate + newDelta * newTokenRate + expectedOutput * outputRate` (where `cachedReused` is `0` if idle `> cacheTtlSec`, compacted, first call, or non-preserving effort change).
- **Switch:** Target model starts cold (`cachedReused = 0` unless previously warmed within TTL), paying `prefixTokens * target.newTokenRate`. `newTokenRate` is the cache-write price where the provider charges one (prefix `>= minCacheTokens`), and the ordinary input price otherwise: Gemini and OpenRouter's DeepSeek cache implicitly with no write fee, so their new tokens bill as input.
- **Example (60,000-token prefix, policy prices):** Staying warm on `gemini-3.1-pro-preview` costs `60,000 × $0.20/M = $0.012` in prefix. Switching to `deepseek-chat-v3-0324` re-sends the prefix cold at `60,000 × $0.25/M = $0.015`, and returning to Gemini later pays `60,000 × $2.00/M = $0.12` cold, ten times the warm read. A switch pays back only if the output savings (`$12` vs `$1` per M) cover those cold prefixes within `expected_remaining_calls`.

**What a switch loses:**
1. **Provider prompt cache warmth** on the old model's prefix (target starts at `0` `cacheRead` on call 1).
2. **Thinking/reasoning blocks:** Pi drops another model's prior thinking blocks across model switches, and providers differ in tool-call / reasoning-effort serialization (`effort_cache_preserving: false` on Google Gemini means even an effort change invalidates the prefix cache).

---

## 4. Compaction Handling & Context Integrity

The plugin never mutates system prompts, tool lists, or history in `before_provider_request`, preserving Pi's prefix byte-for-byte. When Pi compacts history (`session_compact`), the summarized prefix is rewritten, invalidating every provider's cache. Our `session_compact` handler calls `CacheTracker.resetAll()` and sets `compactedSinceLastTurn = true`, turning the next turn into a zero-penalty cold switch window (`cacheResetReason: "compaction"`).

---

## 5. Does a Model Change Take Effect on the Next LLM Call? (Platform Verification)

By inspecting Pi `v1.8.0`'s loop and session projection:
- In [packages/agent/src/agent-loop.ts](https://github.com/Firaolgosa/pi/blob/0e971d1d6/packages/agent/src/agent-loop.ts) (`runLoop`, lines 216–251), each iteration emits `turn_start`, then calls `config.prepareRequest(...)`, and finally calls `streamAssistantResponse(...)` (which runs `transformContext` / `context` before calling `streamFunction(config.model, ...)`).
- In [packages/coding-agent/src/core/agent-session.ts](https://github.com/Firaolgosa/pi/blob/0e971d1d6/packages/coding-agent/src/core/agent-session.ts) (`_installAgentRequestProjection`, lines 874–901), `prepareRequest` snapshots `this.agent.state.model` into `config.model`.

**Result:**
- Calling `pi.setModel()` in `before_agent_start` (turn 0), `turn_start` (turns `1..N`), `tool_execution_end`, or `turn_end`—or returning a model from `registerVirtualModel.route()` inside `prepareRequest`—**takes effect immediately on the very next LLM call**.
- Calling `pi.setModel()` inside `context` (`transformContext`) runs *after* `prepareRequest` has already copied `config.model`, so it would take effect **one call late**—which is why our extension routes before `prepareRequest`.

**Tests verifying this:** [test/platform-switch.test.ts](test/platform-switch.test.ts) (simulates Pi 1.8.0's `turn_start` → `prepareRequest` → stream ordering and checks the model each call streams with; it also checks the hook ordering in Pi's own source when the `pi` fork is checked out next to this repo as `../pi`, and verifies `router/auto` dispatch) and [test/extension-lifecycle.test.ts](test/extension-lifecycle.test.ts) (verifies `before_agent_start` → `turn_start` → `pi.setModel` timing, `/route` controls, JSONL trace logging, and receipt emission; 11/11 tests passing via `npm test`).
