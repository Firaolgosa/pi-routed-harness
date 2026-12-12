# Observed Failures & Brier Calibration (`FAILURES.md`)

> **Status:** `[PENDING HELD-OUT RUNS]` — Run `python3 scripts/routed/summarize_runs.py` after Harbor runs complete and match every observed failure in `runs/` and `traces/` against [PREDICTIONS.md](PREDICTIONS.md).

| Interim Scenario ID | Predicted $p$ ([PREDICTIONS.md](PREDICTIONS.md)) | Observed ($y \in \{0,1\}$) | Evidence (`traces/` / `runs/`) | Explanation of Hit or Miss |
|---|---|---|---|---|
| `warm-cache-switch-spike` | `0.15` | PENDING | PENDING | PENDING |
| `shared-quota-429-storm` | `0.25` | PENDING | PENDING | PENDING |
| `policy-floor-bypass` | `0.05` | PENDING | PENDING | PENDING |

- **Brier Score:** `[PENDING — compute (1/3) * sum((p_i - y_i)^2) once held-out runs finish]`

## Other Plugin / Harness Failures Observed
- `[PENDING — record any non-interim failures seen in runs/ or traces/]`
