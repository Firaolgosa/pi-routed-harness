# Failure Predictions (`PREDICTIONS.md`)

> **Commit timing requirement:** This file MUST be committed to git **before** running the first Harbor held-out task (`HELDOUT.md`), so git history establishes the prior probabilities before outcomes are observed.

Each prediction below estimates the probability $p \in [0, 1]$ that `@firaolgosa/pi-routed-harness` (`policy/policy.yaml` `v1.0.0`) exhibits the corresponding interim failure mode from `trp2-week1-routed-harness/interim/world/` during our Harbor `Best` runs on the held-out SWE-rebench tasks.

| Interim Scenario ID | Mechanism | Predicted Probability ($p$) | Reasoning & Residual Risk |
|---|---|---|---|
| `warm-cache-switch-spike` | `cache-invalidation-dropped` | **0.15** | `CacheTracker` + `estimateStayVsSwitch` explicitly block switching off warm sessions unless `amortizesWithinCalls <= 4` or `session_compact` / TTL already cooled the cache; `before_provider_request` is untouched and `preserve_warm_cache_effort_on_non_preserving_providers` prevents Gemini effort-change cache wipes. Residual `15%` risk: an emergency `step_up.run_signal` firing on a late turn with a very long prefix can still force a cold write on `strong` that fails to amortize if the task ends shortly after, or provider TTL eviction can occur earlier than `1800s`/`300s`. |
| `shared-quota-429-storm` | `rate-limit-per-process` | **0.25** | Using paid `openrouter/deepseek/deepseek-chat-v3-0324` + `google/gemini-2.5-pro` instead of OpenRouter `:free` avoids the `20 rpm / 50 rpd` hard ceiling, and `routed_subtask` runs single isolated subprocesses rather than parallel multi-worker swarms. Residual `25%` risk: Google AI Studio rate limits are project-scoped across concurrent Harbor containers (`--n-concurrent`), so running multiple tasks in parallel on one `GEMINI_API_KEY` or using `hosted-llm` on the same key can still trigger upstream `HTTP 429`s. |
| `policy-floor-bypass` | `gate-bypassed-by-mislabelled-source` | **0.05** | `evaluatePolicy()` applies `sensitive_paths` (`payments/`, `auth/`, `crypto/`, `security/`, `billing/`) strictly *after* any engine recommendation, and `HostedLlmEngine` instructs the classifier to ignore cost-nudging phrases in task text. Residual `5%` risk: on Turn 0, if a SWE-rebench issue mentions a bug symptom without naming a file under `payments/` or `auth/`, the router cannot enforce the sensitive floor until a tool call reads or edits a path matching `sensitive_paths` on Turn 1+. |

---

## Post-Run Brier Scoring Plan

After all held-out runs finish and `FAILURES.md` records binary outcomes $y_i \in \{0, 1\}$ (`1` if observed in any `Best` run/trace, `0` otherwise), compute:

$$
\text{Brier Score} = \frac{1}{3} \sum_{i=1}^{3} (p_i - y_i)^2
$$

Run `python3 scripts/routed/summarize_runs.py` to inspect `traces/*.jsonl` for `429` events, unamortized warm switches (`switchRatio > 1.15` & `actualUsage.cacheWrite > 10000`), and any sensitive-path floor misses (`floorApplied === false` when `touchedFiles` matched `sensitive_paths`).
