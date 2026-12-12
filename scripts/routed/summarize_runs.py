#!/usr/bin/env python3
"""
Summarize Harbor `runs/` and plugin `traces/` across HELDOUT.md tasks for RESULTS.md and FAILURES.md.
Computes every required metric strictly from committed/generated files with zero extrapolation.
"""

from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path
from typing import Any


def parse_heldout_ids(path: Path) -> list[str]:
    if not path.exists():
        return []
    ids: list[str] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        if raw.lstrip().startswith("#"):
            continue
        line = raw.split(":", 1)[0].strip()
        if not line or line.startswith("[") or line.startswith("|") or line.startswith("<!--"):
            continue
        if line.startswith("- "):
            line = line[2:].strip()
        if line:
            ids.append(line)
    return ids


def find_trial_results(config_dir: Path) -> list[dict[str, Any]]:
    if not config_dir.exists():
        return []
    results = []
    for p in sorted(config_dir.rglob("result.json")):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            data["_path"] = str(p)
            results.append(data)
        except json.JSONDecodeError:
            continue
    return results


def load_trace_outcomes(traces_dir: Path, runs_dir: Path | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    decisions: list[dict[str, Any]] = []
    outcomes: list[dict[str, Any]] = []
    jsonl_files: list[Path] = []
    if traces_dir.exists():
        jsonl_files.extend(sorted(traces_dir.glob("*.jsonl")))
    if runs_dir is not None and (runs_dir / "Best").exists():
        jsonl_files.extend(sorted((runs_dir / "Best").rglob("routed-traces/*.jsonl")))
    seen: set[Path] = set()
    for p in jsonl_files:
        rp = p.resolve()
        if rp in seen:
            continue
        seen.add(rp)
        for raw in p.read_text(encoding="utf-8").splitlines():
            if not raw.strip():
                continue
            try:
                rec = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if rec.get("type") == "decision":
                decisions.append(rec)
            elif rec.get("type") == "outcome":
                outcomes.append(rec)
    return decisions, outcomes


def extract_reward(trial: dict[str, Any]) -> float:
    vr = trial.get("verifier_result") or {}
    rewards = vr.get("rewards")
    if isinstance(rewards, dict):
        if "reward" in rewards:
            return float(rewards["reward"])
        if rewards:
            return float(next(iter(rewards.values())))
    if isinstance(rewards, (int, float)):
        return float(rewards)
    return 0.0


def summarize_config(config: str, heldout_ids: list[str], runs_dir: Path, traces_dir: Path) -> dict[str, Any]:
    trials = find_trial_results(runs_dir / config)
    passed = 0
    total_cost = 0.0
    total_input = 0
    total_cache = 0
    total_output = 0
    wall_times_s: list[float] = []

    for t in trials:
        if extract_reward(t) >= 1.0:
            passed += 1
        ar = t.get("agent_result") or {}
        total_cost += float(ar.get("cost_usd") or 0.0)
        total_input += int(ar.get("n_input_tokens") or 0)
        total_cache += int(ar.get("n_cache_tokens") or 0)
        total_output += int(ar.get("n_output_tokens") or 0)

        started = t.get("started_at")
        finished = t.get("finished_at")
        if started and finished:
            try:
                from datetime import datetime

                dt = datetime.fromisoformat(finished.replace("Z", "+00:00")) - datetime.fromisoformat(
                    started.replace("Z", "+00:00")
                )
                wall_times_s.append(dt.total_seconds())
            except ValueError:
                pass

    decisions, outcomes = load_trace_outcomes(traces_dir, runs_dir) if config == "Best" else ([], [])
    latencies = [
        float(d["actualUsage"]["latencyMs"])
        for d in decisions
        if isinstance(d.get("actualUsage"), dict) and float(d["actualUsage"].get("latencyMs") or 0) > 0
    ]
    switches = sum(int(o.get("switches") or 0) for o in outcomes)

    denom_tokens = total_input + total_cache
    cache_hit_rate = (total_cache / denom_tokens) if denom_tokens > 0 else 0.0
    cost_per_passed = (total_cost / passed) if passed > 0 else None

    return {
        "config": config,
        "heldout_total": len(heldout_ids),
        "trials_found": len(trials),
        "passed": passed,
        "total_cost_usd": round(total_cost, 6),
        "cost_per_passed_usd": round(cost_per_passed, 6) if cost_per_passed is not None else None,
        "total_input_tokens": total_input,
        "total_cache_tokens": total_cache,
        "total_output_tokens": total_output,
        "cache_hit_rate": round(cache_hit_rate, 4),
        "median_latency_ms": round(statistics.median(latencies), 1) if latencies else None,
        "median_wall_clock_s": round(statistics.median(wall_times_s), 1) if wall_times_s else None,
        "switches": switches if config == "Best" else 0,
        "decisions_logged": len(decisions),
    }


def check_interim_failures(decisions: list[dict[str, Any]], outcomes: list[dict[str, Any]]) -> dict[str, Any]:
    warm_spikes = [
        d
        for d in decisions
        if d.get("switched")
        and isinstance(d.get("stayEstimate"), dict)
        and isinstance(d.get("switchEstimate"), dict)
        and d["stayEstimate"].get("cacheWarm")
        and float(d["switchEstimate"].get("estimatedUsd") or 0)
        > float(d["stayEstimate"].get("estimatedUsd") or 0) * 1.15
    ]
    rate_limit_429 = sum(int(o.get("rateLimitEvents429") or 0) for o in outcomes)
    floor_misses = [
        d
        for d in decisions
        if isinstance(d.get("engineInputs"), dict)
        and d["engineInputs"].get("sensitivePathHit")
        and not d.get("floorApplied")
    ]
    return {
        "warm_cache_switch_spike_hits": len(warm_spikes),
        "shared_quota_429_events": rate_limit_429,
        "policy_floor_bypass_misses": len(floor_misses),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--heldout", type=Path, default=Path("HELDOUT.md"))
    parser.add_argument("--runs", type=Path, default=Path("runs"))
    parser.add_argument("--traces", type=Path, default=Path("traces"))
    args = parser.parse_args()

    heldout_ids = parse_heldout_ids(args.heldout)
    summary = {
        "heldout_ids_count": len(heldout_ids),
        "configs": [summarize_config(cfg, heldout_ids, args.runs, args.traces) for cfg in ("A", "B", "Best")],
    }
    decisions, outcomes = load_trace_outcomes(args.traces, args.runs)
    summary["failure_audit"] = check_interim_failures(decisions, outcomes)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
