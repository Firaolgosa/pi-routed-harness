# Evaluation Results (`RESULTS.md`)

> **Status:** `[PENDING HELD-OUT RUNS]` — Run `./scripts/routed/run_harbor.sh A|B|Best HELDOUT.md` on the 5 held-out ids in [HELDOUT.md](HELDOUT.md) (`PREDICTIONS.md` is already committed), then populate this table strictly from `python3 scripts/routed/summarize_runs.py --heldout HELDOUT.md --runs runs --traces traces`.

- **Harbor version:** `0.28.0`
- **Agent adapter:** `pi` (`@earendil-works/pi-coding-agent@1.8.0`; `Best` uses `scripts.routed.harbor_routed_pi:RoutedPiAgent` subclassing `harbor.agents.installed.pi.Pi`)
- **Best engine:** `heuristic` (or `hosted-llm` if selected)

| Configuration | Passed / Total | Cost / Passed Task (Total) | Cached Input | Uncached Input | Output | Cache Hit Rate | Median Latency / Call | Wall-Clock / Task | Switches |
|---|---|---|---|---|---|---|---|---|---|
| **A** (`google/gemini-3.1-pro-preview`) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | 0 |
| **B** (`openrouter/deepseek/deepseek-chat-v3-0324`) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | 0 |
| **Best** (`@firaolgosa/pi-routed-harness`) | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |

## Where Best Did Worse Than A
- `[PENDING — state plainly every held-out task ID where A passed and Best failed, or where Best cost/latency exceeded A]`
