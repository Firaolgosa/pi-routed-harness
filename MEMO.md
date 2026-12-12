# Memo to Copperline VP of Engineering (`MEMO.md`)

**To:** VP of Engineering, Copperline (Toronto)  
**From:** Internal Tooling Team  
**Subject:** Routed Harness Pilot — Controls, Expected Trade-offs, and Switch-Off Plan  

---

## Recommendation

**Hold. Do not turn routing on by default yet.** We have no held-out evidence that it saves money or keeps the pass rate, because the evaluation could not run: the paid models were out of reach (no credit, free-tier limits), and the free-tier rerun failed while installing the agent over a slow connection. The plugin, its policy, and its off switch are built and tested (12 of 12 unit tests), and can be piloted as soon as the evaluation runs.

---

## What Routing Saved and Cost on These Tasks

- **Measured:** Configuration A (Gemini 3.8 Flash, no routing) passed 0 of 5 held-out tasks, using 50,956 input and 2,049 output tokens, $0.041 at list price. Every task was stopped by the free tier's 5-requests-per-minute limit, so this says more about the quota than the model. B and Best were not run. See [RESULTS.md](RESULTS.md).
- **What the router would do first:** run offline on the 5 held-out issue texts (no model call), it starts every task on the free cheap model (`nemotron-3-ultra:free`). Its estimate for that first call is $0, against about $0.0085 at list price on the strong model (`gemini-3.8-flash`). That is one call's estimate, not a task's cost, and it does not show the cheap model can solve the task.
- **The cost it can add:** each switch re-sends the conversation to a model whose cache is cold. On a 60K-token conversation, going back to Gemini cold costs about $0.12, against $0.012 warm. The router prices this before every switch and refuses switches that do not pay back.
- **Guardrails in place:** it never drops below the strong model on `payments/`, `auth/`, `crypto/`, `security/` or `billing/` paths, whatever the ticket text says, and it steps up after a failing test or repeated edits.

---

## What an Engineer Will See

1. **Live status & `/route` inspection:** Every session displays the active model, effort, and policy rule fired. Typing `/route` explains the last five decisions in plain English—including why a switch happened or was blocked, stay vs switch cost estimates, and actual provider tokens.
2. **End-of-task receipt:** When a task finishes, Pi prints the model mix, switch count, total spend, cache hit rate, and an explicitly labelled **`[ESTIMATE]`** of what staying pinned to `google/gemini-3.1-pro-preview` would have cost.
3. **Full audit trail:** Every decision and provider usage report is logged as JSONL under `traces/`.

---

## How to Turn It Off Immediately

An engineer (or platform admin) can return Pi to a single pinned strong model at any time with zero code or config edits:

- **Inside a running session:** type `/route off`
- **From CLI / Harbor / environment:** pass `--no-routing` or set `PI_ROUTED_OFF=1`
- **To uninstall completely:** `pi remove @firaolgosa/pi-routed-harness`
