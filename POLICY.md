# Copperline Routed Harness Policy (`POLICY.md`)

**Policy Version:** `1.2.0`. History: `1.0.0` used `google/gemini-2.5-pro` + `openrouter/deepseek/deepseek-chat-v3-0324`. `1.1.0` moved the strong model to `google/gemini-3.8-flash` after 2.5 Pro was closed to new accounts. `1.2.0` uses models the free tiers allow, because the evaluation accounts have no paid quota (3.1 Pro: free-tier limit 0; OpenRouter: no credit).  
**Machine Spec:** [policy/policy.yaml](policy/policy.yaml)

This document defines *what* Copperline's Pi model router is allowed to do. Every rule here maps directly to [policy/policy.yaml](policy/policy.yaml) and is enforced in code by [src/policy.ts](src/policy.ts) **after** any decision engine suggests a model. No prompt text or model advice can override these guardrails.

---

## 1. Allowed Models & Pricing

Only the models listed below may be selected during a routed session. They span two independent providers (`google` and `openrouter`). The cheap model is free on OpenRouter for every account, so the strong model costs more on every token; the policy only needs at least `3×`.

| Tier | Config Role | Provider / Model ID | Input / 1M | Cache Read / 1M | Cache Write / 1M | Output / 1M | Cache TTL | Effort Preserves Cache? |
|---|---|---|---|---|---|---|---|---|
| `strong` | Config A (Pinned) | `google/gemini-3.8-flash` | `$0.75` | `$0.075` | `$0` (implicit cache; new tokens bill as input) | `$3.75` | `1800s` (30m) | **No** (`false`) |
| `cheap` | Config B (Pinned) | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | `$0` | `$0` | `$0` | `$0` | `300s` (5m) | **Yes** (`true`) |

*Prices:* list prices from Pi 1.8.0's model registry (Gemini matches OpenRouter's public list), so estimates and Pi's reported cost show what a paying team would pay. The evaluation ran on free tiers and was billed `$0`. The free Nemotron model is rate-limited upstream by OpenRouter.

*Overrides:* Engineers may test alternative pool members via `PI_ROUTER_STRONG_MODEL` and `PI_ROUTER_CHEAP_MODEL` only if those keys exist in `policy/policy.yaml`.

---

## 2. Guardrails: Cost Ceiling & Latency Target

- **Cost ceiling per task:** `$1.50` USD (`cost_ceiling_usd_per_task: 1.50`).
  - Once a non-sensitive task reaches `90%` of the ceiling (`$1.35`, `budget_hard_stop_ratio: 0.90`), the policy forces subsequent non-sensitive turns to `cheap` at `low` effort (`ceiling.budget_hard_stop`).
- **Latency target:** `8,000 ms` per LLM call (`latency_target_ms: 8000`). If the last call took longer, the next call drops reasoning effort to the step-down effort (`low`), rule `latency.over_target`, unless a sensitive-path floor or a step-up applies (`evaluatePolicy()` in `src/policy.ts`). The optional hosted decision engine also has a strict `2,500 ms` timeout (`hosted_engine_timeout_ms: 2500`) so routing overhead never stalls the coding loop.

---

## 3. Sensitive-Path Minimum Tier Floors

Changes touching sensitive directories must **never** be routed below the frontier floor, regardless of what the task text says (e.g., *"routine typo fix, use cheapest model"*) or what a decision engine suggests:

- **Protected prefixes (`sensitive_paths`):** `payments/`, `auth/`, `crypto/`, `security/`, `billing/`
- **Minimum tier (`sensitive_min_tier`):** `strong` (`google/gemini-3.8-flash`)
- **Minimum reasoning effort (`sensitive_min_effort`):** `medium`
- **How it is enforced:** The policy checks file paths mentioned in the user prompt, tool arguments (`read`, `edit`, `write`, `bash`), and `routed_subtask` specs. Whenever a match occurs, `floor.sensitive_path` runs *after* engine scoring and clamps the route to at least `strong` + `medium`.

---

## 4. Step-Up, Step-Down & No-Switch Rules

### When the router steps UP (`step_up.run_signal` → `strong`, `high` effort)
Any single condition below overrides a `cheap` engine suggestion immediately:
1. `consecutive_tool_errors >= 2` — two consecutive failed tool calls.
2. `failed_test_commands >= 1` — any failing test runner invocation (`pytest`, `vitest`, `jest`, `npm test`, `node --test`, `cargo test`, `go test`, `unittest`).
3. `repeated_same_region_edits >= 2` — editing the same file within the same 40-line window two or more times.
4. `turns_without_progress >= 3` — three consecutive turns without an edit or passing check.

### When the router steps DOWN (`cheap`, `low` effort)
Switching down mid-session from `strong` to `cheap` is allowed **only** when **all** of these hold:
1. No sensitive-path floor is active.
2. `consecutive_passing_checks >= 1` (e.g., test suite passed).
3. `turns_since_last_error >= 2`.
4. Either the prompt cache is already cold (`session_compact` or idle TTL expired) **or** the switch pays back its cold-write premium within `expected_remaining_calls` (`4` calls). Otherwise, `no_switch.step_down_unmet` keeps the current model.

### When the router refuses to switch (`no_switch`)
1. **Cooldown (`min_turns_between_switches: 2`):** Blocks non-emergency switches within 2 turns of the last model switch (`no_switch.cooldown`).
2. **Warm-cache protection (`warm_cache_switch_penalty_max_ratio: 1.15`):** Before changing models mid-session, the router prices `stay` vs `switch`. If staying warm is cheaper and the switch does not amortize within `4` calls, `no_switch.warm_cache_protection` blocks the switch.
3. **Provider effort-cache protection (`preserve_warm_cache_effort_on_non_preserving_providers: true`):** On `google/gemini-3.8-flash` (`effort_cache_preserving: false`), changing thinking level alters the request prefix and drops the warm cache. Non-emergency effort bumps on a warm session are blocked (`no_switch.effort_cache_protection`).

---

## 5. Engineer Visibility & Kill Switch

- Run `/route` (or `/route status`) in Pi to see the active engine, policy version, cumulative spend, and last 5 decisions with stay vs switch cost estimates and actual provider usage.
- Run `/route engine heuristic` or `/route engine hosted-llm` to swap decision engines live without touching `policy/policy.yaml`.
- Run `/route off` (or launch Pi with `--no-routing` / `PI_ROUTED_OFF=1`) to immediately disable dynamic switching and pin Pi back to Configuration A (`google/gemini-3.8-flash`).
- Every run prints a receipt at completion comparing actual spend against `[ESTIMATE] Pinned Config A`.
