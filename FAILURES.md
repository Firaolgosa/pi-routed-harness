# Observed Failures & Brier Calibration (`FAILURES.md`)

**No plugin failure could be observed, because the plugin never ran on a held-out task.** Best was not run: the OpenRouter account had no credit and the Gemini key's free tier allows 0 requests to `gemini-3.1-pro`, as [RESULTS.md](RESULTS.md) explains. The only held-out run, Configuration A, does not load the plugin, and it failed in setup.

## Predicted scenarios

| Interim scenario | Predicted *p* ([PREDICTIONS.md](PREDICTIONS.md)) | Observed | Evidence | Why |
|---|---|---|---|---|
| `warm-cache-switch-spike` | 0.15 | **not observable** | no Best runs; `traces/` holds only offline turn-0 records, which have no warm cache | The plugin needs a live session with a warm prefix to make this mistake. |
| `shared-quota-429-storm` | 0.25 | **not observable for the plugin** | see note below | Best never made a call. |
| `policy-floor-bypass` | 0.05 | **not observable** | [traces/offline-turn0/](traces/offline-turn0/): no held-out issue names a sensitive path, so no floor was tested | The 5 held-out issues touch no `payments/`, `auth/`, `crypto/`, `security/` or `billing/` path at turn 0. |

**Brier score: not computed.** The Brier score needs an outcome (0 or 1) for each prediction. With no Best run, recording 0 ("did not happen") would claim the plugin avoided failures it was never given the chance to cause, and that would flatter the score. A score will be computed once Best runs exist: `(1/3) Σ (p_i − y_i)²`.

**Note on quotas:** the Gemini key did hit quota errors, outside any plugin run. The key test on 2026-12-12 got `429 RESOURCE_EXHAUSTED` with `limit: 0` on the free tier. That is an account limit, not the per-process rate-limit storm predicted for `shared-quota-429-storm`, and the plugin was not involved, so it is not counted as an occurrence.

## Other failures seen (harness and environment, not the plugin)

| # | Where | What happened | Evidence | Status |
|---|---|---|---|---|
| 1 | A attempt, 4 tasks | Pi exited at start: `No API key found for google`. Harbor does not forward keys for `google/...` model names. | `runs/_attempts/A-1-no-provider-key/week1-A/*/agent/pi.txt` | Fixed in `run_harbor.sh` (commit `32e64a8`) |
| 2 | A attempt, `sigma67__ytmusicapi-909_interface` | Task image download cut off at 118 of 193 MB | `runs/_attempts/.../sigma67__ytmusicapi-909_interfac__uUpibad/exception.txt` | Image downloaded again afterwards |
| 3 | Run script, first try | `ENV_ARGS[@]: unbound variable` under macOS bash 3.2 | terminal output, 2026-12-12 | Fixed (commit `76268c3`) |
| 4 | Run script, second try | Bare held-out ids matched none of the dataset's `swe-rebench/<id>` task names | terminal output, 2026-12-12 | Fixed (commit `48f9108`) |
| 5 | Model pool | `gemini-2.5-pro`: `404 ... no longer available to new users` | key test, 2026-12-12 | Policy `1.1.0` uses `gemini-3.1-pro-preview` |
| 6 | Accounts | Gemini free tier `limit: 0` for `gemini-3.1-pro` (429); OpenRouter `402` (out of credit) | key test, 2026-12-12 | Policy `1.2.0` moved to free-tier models (`gemini-3.8-flash`, `nemotron-3-ultra:free`), both checked live |
| 8 | A attempt 2, all 5 tasks | Agent setup (nvm, Node, Pi downloaded inside each container) timed out or failed over a slow connection; one task image build failed downloading `uv` | `runs/_attempts/A-2-free-tier-agent-setup/week1-A/*/result.json` | Setup limit raised 4×, one retry on setup/network errors |
| 9 | A attempt 3 (reported run), all 5 tasks | Gemini free tier: `429 RESOURCE_EXHAUSTED`, `generate_content_free_tier_requests, limit: 5` (per minute), after 3 to 9 turns; with 3 tasks in parallel. A runs without the plugin, so this is not a plugin failure, but it is the quota exhaustion that `shared-quota-429-storm` predicts for Best on a shared key. | `runs/A/week1-A/*/agent/pi.txt` | Open: needs a paid tier or one task at a time |
| 7 | Estimator (found in review, before any run) | A cold prefix was priced at the cache-write rate; with Gemini's $0 write fee a cold switch looked free | `src/estimator.ts`, regression test in `test/router.test.ts` | Fixed (commit `7882941`) |
