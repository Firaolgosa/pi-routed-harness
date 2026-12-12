# The Routed Harness: TRP2 Week 1 Final (`@firaolgosa/pi-routed-harness`)

A cache-aware, policy-governed model router, packaged as an extension for **`@earendil-works/pi-coding-agent` `1.8.0`**. This repository holds the plugin, its policy and design, the Harbor evaluation harness, and the held-out results.

The plugin was first developed inside a fork of Pi ([`Firaolgosa/pi`](https://github.com/Firaolgosa/pi), commit `0e971d1d6`) and moved here as a standalone repository. This repository contains no upstream Pi code.

---

## Pinned versions and adapter

- **Pi version:** `@earendil-works/pi-coding-agent` **`1.8.0`**
- **Plugin package:** `@firaolgosa/pi-routed-harness` **`1.0.0`** (this repository's root: [package.json](package.json), [src/](src/))
- **Policy:** `v1.2.0` ([policy/policy.yaml](policy/policy.yaml) · [POLICY.md](POLICY.md))
- **Harbor:** **`0.28.0`** (installed in `.venv-harbor/`)
- **Agent adapter:**
  - `A` and `B`: Harbor's built-in `pi` adapter (`--agent pi --ak version=1.8.0`)
  - `Best`: `scripts.routed.harbor_routed_pi:RoutedPiAgent` ([harbor_routed_pi.py](scripts/routed/harbor_routed_pi.py)), a subclass of `harbor.agents.installed.pi.Pi` that uploads `package.json`, `src/` and `policy/` into the container and registers the plugin in Pi's `settings.json`
- **Model pool:**
  - **Configuration A (strong, pinned):** `google/gemini-3.8-flash`
  - **Configuration B (cheap, pinned):** `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`
  - **Configuration Best:** Pi with this plugin (`heuristic` or `hosted-llm` engine)

Prices used by the switch-cost estimator are in [policy/policy.yaml](policy/policy.yaml).

---

## Install the plugin into the pinned Pi (one command)

From the repository root:

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.8.0 && pi install .
```

Run the tests (Node `>= 22.17`, uses `--experimental-strip-types`; no `npm install` needed, since the plugin only imports Pi types):

```bash
npm test
```

---

## Run a configuration through Harbor (one command)

Set up Harbor once (Python 3.12, Docker running):

```bash
python3.12 -m venv .venv-harbor && .venv-harbor/bin/pip install harbor==0.28.0
```

Run `A`, `B` or `Best` on every task id in [HELDOUT.md](HELDOUT.md):

```bash
./scripts/routed/run_harbor.sh Best HELDOUT.md
```

The script refuses to run until `PREDICTIONS.md` is committed. Output goes to `runs/<config>/`; `Best` writes its decision records under each trial's `routed-traces/`.

Record the router's turn-0 decision on each held-out issue offline (no model call, no API key; writes to `traces/offline-turn0/`):

```bash
node --experimental-strip-types scripts/routed/offline_turn0.ts
```

Summarize `runs/` and `traces/` into the figures for [RESULTS.md](RESULTS.md):

```bash
python3 scripts/routed/summarize_runs.py --heldout HELDOUT.md --runs runs --traces traces
```

---

## Submission status

No held-out configuration produced a measured result: the provider accounts had no usable credit (see [RESULTS.md](RESULTS.md) and [KNOWN_GAPS.md](KNOWN_GAPS.md)). Everything in this repository that reports a number is backed by a run file, a trace, or a unit test.

## Deliverables

| File | What it holds |
|---|---|
| [POLICY.md](POLICY.md) + [policy/policy.yaml](policy/policy.yaml) | Allowed models, cost ceiling, latency target, sensitive-path floors, step-up / step-down / no-switch rules |
| [DESIGN.md](DESIGN.md) | Engines and their interface, routing levels, switch-cost model, compaction, next-call timing |
| [HELDOUT.md](HELDOUT.md) | The shared held-out task ids, unchanged |
| [runs/](runs/) | Harbor output of A, B and Best |
| [traces/](traces/) | One JSONL record per Best routing decision |
| [RESULTS.md](RESULTS.md) | A, B and Best on the held-out ids |
| [PREDICTIONS.md](PREDICTIONS.md) | Failure-scenario probabilities, committed before the first held-out run |
| [FAILURES.md](FAILURES.md) | Observed plugin failures, matched to predictions |
| [CLAIMS.md](CLAIMS.md) · [KNOWN_GAPS.md](KNOWN_GAPS.md) | Claims with confidence and evidence; known gaps |
| [MEMO.md](MEMO.md) | One-page recommendation to Copperline's VP of Engineering |

---

## Credit and what is ours

- **Adapted from upstream Pi** ([`earendil-works/pi`](https://github.com/earendil-works/pi), MIT):
  - The `pi.registerVirtualModel("router", "auto")` pattern in [src/index.ts](src/index.ts) follows Pi's `examples/extensions/jev-router.ts`.
  - The isolated `pi --mode json --no-session` subprocess in [src/subtask.ts](src/subtask.ts) follows Pi's `examples/extensions/subagent/index.ts`.
- **Harbor:** [harbor_routed_pi.py](scripts/routed/harbor_routed_pi.py) subclasses Harbor's built-in `Pi` adapter; Harbor itself is not vendored.
- **Our own work:** everything else. That covers the two-engine router, policy loading and floor enforcement, the switch-cost estimator, compaction handling, the `/route` command and kill switch, the trace logger and receipt, the tests, the Harbor runner and summarizer, the policy, and all the documents above.
