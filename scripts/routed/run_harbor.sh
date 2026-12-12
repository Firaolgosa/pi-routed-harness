#!/usr/bin/env bash
set -euo pipefail

# One-command Harbor runner for Configurations A, B, and Best on HELDOUT.md.
# Usage: ./scripts/routed/run_harbor.sh <A|B|Best> [HELDOUT.md]

CONFIG="${1:-}"
HELDOUT_FILE="${2:-HELDOUT.md}"
DATASET="${HARBOR_DATASET:-swe-rebench/swe-rebench-leaderboard}"
N_CONCURRENT="${HARBOR_CONCURRENCY:-1}"
PI_VERSION="${PI_PINNED_VERSION:-1.8.0}"

if [[ ! "$CONFIG" =~ ^(A|B|Best)$ ]]; then
  echo "Usage: $0 <A|B|Best> [HELDOUT.md]" >&2
  exit 1
fi

if [[ ! -f "$HELDOUT_FILE" ]]; then
  echo "Error: $HELDOUT_FILE not found." >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HARBOR_BIN="${HARBOR_BIN:-$REPO_ROOT/.venv-harbor/bin/harbor}"
if [[ ! -x "$HARBOR_BIN" ]]; then
  HARBOR_BIN="$(command -v harbor || true)"
fi
if [[ -z "$HARBOR_BIN" ]]; then
  echo "Error: 'harbor' CLI not found. Install Harbor in .venv-harbor or PATH." >&2
  exit 1
fi

# Enforce assignment rule: PREDICTIONS.md must be committed BEFORE the first held-out run.
if [[ -n "$(git -C "$REPO_ROOT" status --porcelain PREDICTIONS.md 2>/dev/null)" ]] || ! git -C "$REPO_ROOT" log -1 --oneline -- PREDICTIONS.md | grep -q .; then
  echo "Error: Commit PREDICTIONS.md before running held-out Harbor tasks (git history must precede runs)." >&2
  exit 1
fi

if [[ "${HARBOR_PRINT_CONFIG_ONLY:-0}" != "1" ]] && ! docker info >/dev/null 2>&1; then
  echo "Error: Docker daemon is not running. Start Docker Desktop (4GB+ RAM, ~30GB free disk) first." >&2
  exit 1
fi

# Extract non-empty task IDs from HELDOUT.md (supports `<id>` and `<id>: https://...`)
INCLUDE_ARGS=()
TASK_COUNT=0
while IFS= read -r line; do
  [[ "$line" =~ ^[[:space:]]*# ]] && continue
  clean="${line%%:*}"
  clean="$(echo "$clean" | sed 's/^[[:space:]-]*//;s/[[:space:]]*$//')"
  if [[ -n "$clean" && "$clean" != \[* && "$clean" != \|* ]]; then
    # Harbor names package tasks "<org>/<id>" (e.g. swe-rebench/copier-org__copier-2646);
    # HELDOUT.md keeps the bare ids unchanged, so add the dataset's org here.
    [[ "$clean" != */* ]] && clean="${DATASET%%/*}/$clean"
    INCLUDE_ARGS+=(-i "$clean")
    TASK_COUNT=$((TASK_COUNT + 1))
  fi
done < "$HELDOUT_FILE"

if [[ "$TASK_COUNT" -eq 0 ]]; then
  echo "Error: No task IDs found in $HELDOUT_FILE." >&2
  exit 1
fi

JOBS_DIR="$REPO_ROOT/runs/$CONFIG"
mkdir -p "$JOBS_DIR" "$REPO_ROOT/traces"
export PYTHONPATH="$REPO_ROOT:${PYTHONPATH:-}"

case "$CONFIG" in
  A)
    AGENT="pi"
    MODEL="${PI_ROUTER_STRONG_MODEL:-google/gemini-3.8-flash}"
    ENV_ARGS=()
    ;;
  B)
    AGENT="pi"
    MODEL="${PI_ROUTER_CHEAP_MODEL:-openrouter/nvidia/nemotron-3-ultra-550b-a55b:free}"
    ENV_ARGS=()
    ;;
  Best)
    AGENT="scripts.routed.harbor_routed_pi:RoutedPiAgent"
    MODEL="${PI_ROUTER_STRONG_MODEL:-google/gemini-3.8-flash}"
    ENV_ARGS=(
      --agent-env "PI_ROUTER_POLICY=/tmp/harbor-pi-routed/policy/policy.yaml"
      --agent-env "PI_ROUTER_TRACE_DIR=/logs/agent/routed-traces"
      --agent-env "PI_ROUTER_ENGINE=${PI_ROUTER_ENGINE:-heuristic}"
    )
    ;;
esac

# Provider keys the configuration needs. Pi's `google` provider reads GEMINI_API_KEY,
# but Harbor only auto-forwards keys for model names LiteLLM recognises, and it does
# not recognise `google/...`, so pass them explicitly. They are passed as ${VAR}
# templates: Harbor resolves them at runtime, so runs/*/config.json never holds a key.
case "$CONFIG" in
  A) NEEDED_KEYS=(GEMINI_API_KEY) ;;
  B) NEEDED_KEYS=(OPENROUTER_API_KEY) ;;
  Best) NEEDED_KEYS=(GEMINI_API_KEY OPENROUTER_API_KEY) ;;
esac
for key in "${NEEDED_KEYS[@]}"; do
  if [[ -z "${!key:-}" && "${HARBOR_PRINT_CONFIG_ONLY:-0}" != "1" ]]; then
    echo "Error: $key is not set in this shell; configuration $CONFIG needs it." >&2
    exit 1
  fi
  ENV_ARGS+=(--agent-env "$key=\${$key}")
done

# Harbor installs nvm, Node and Pi inside every task container. On a slow link that can exceed the
# default 360 s agent-setup limit, so allow more time and retry setup/network failures once.
EXTRA_FLAGS=(
  --agent-setup-timeout-multiplier "${HARBOR_SETUP_TIMEOUT_MULTIPLIER:-4}"
  --max-retries "${HARBOR_MAX_RETRIES:-1}"
  --retry-include AgentSetupTimeoutError --retry-include NetworkConnectionError
)
if [[ "${HARBOR_PRINT_CONFIG_ONLY:-0}" == "1" ]]; then
  EXTRA_FLAGS+=(--print-config)
fi

echo "Running Harbor config=$CONFIG agent=$AGENT model=$MODEL tasks=$TASK_COUNT dataset=$DATASET"
exec "$HARBOR_BIN" run \
  -d "$DATASET" \
  "${INCLUDE_ARGS[@]}" \
  -a "$AGENT" \
  --ak "version=$PI_VERSION" \
  -m "$MODEL" \
  -n "$N_CONCURRENT" \
  -o "$JOBS_DIR" \
  --job-name "week1-${CONFIG}" \
  ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} \
  ${EXTRA_FLAGS[@]+"${EXTRA_FLAGS[@]}"}
