# Memo to Copperline VP of Engineering (`MEMO.md`)

**To:** VP of Engineering, Copperline (Toronto)  
**From:** Internal Tooling Team  
**Subject:** Routed Harness Pilot — Controls, Expected Trade-offs, and Switch-Off Plan  

---

## Recommendation

**`[PENDING HELD-OUT RUNS — replace this line with SHIP / HOLD / DO NOT SHIP once RESULTS.md compares Best vs A and B across HELDOUT.md]`**

Do not roll out dynamic routing by default until we confirm on the held-out SWE-rebench suite that `Best` preserves Configuration A's pass rate (`google/gemini-3.1-pro-preview`) while reducing cost per passed task cleanly after accounting for cold-cache writes. Even if empirical savings prove marginal on short tasks, the policy guardrails, per-call cost transparency, and one-command kill switch are ready for gated evaluation.

---

## What Routing Saved and Cost (Held-Out Evidence)

- **Configuration A (`google/gemini-3.1-pro-preview` pinned):** `[PENDING — see RESULTS.md]`
- **Configuration B (`openrouter/deepseek/deepseek-chat-v3-0324` pinned):** `[PENDING — see RESULTS.md]`
- **Configuration Best (`@firaolgosa/pi-routed-harness`):** `[PENDING — see RESULTS.md]`
- **Cache-aware guardrails already active:** The router refuses to switch off a warm session when re-sending the prefix cold outweighs near-term savings, enforces sensitive-path floors (`payments/`, `auth/`, `crypto/`, `security/`, `billing/`) regardless of ticket text, and steps up immediately on failing tests or repeated edits.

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
