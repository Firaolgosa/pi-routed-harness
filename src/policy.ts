import * as fs from "node:fs";
import * as path from "node:path";
import { estimateStayVsSwitch, type CacheTracker } from "./estimator.ts";
import type {
	EngineSuggestion,
	ModelSpec,
	ModelTier,
	PolicyDecision,
	ReasoningEffort,
	RoutingPolicy,
	SessionSignals,
} from "./types.ts";

const EFFORT_RANK: Record<ReasoningEffort, number> = {
	off: 0,
	minimal: 1,
	low: 2,
	medium: 3,
	high: 4,
	xhigh: 5,
};

function maxEffort(a: ReasoningEffort, b: ReasoningEffort): ReasoningEffort {
	return EFFORT_RANK[a] >= EFFORT_RANK[b] ? a : b;
}

function stripYamlComment(line: string): string {
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === "'" && !inDouble) inSingle = !inSingle;
		else if (ch === '"' && !inSingle) inDouble = !inDouble;
		else if (ch === "#" && !inSingle && !inDouble) {
			return line.slice(0, i);
		}
	}
	return line;
}

function parseScalar(raw: string): unknown {
	const s = raw.trim();
	if (s === "true") return true;
	if (s === "false") return false;
	if (s === "null" || s === "~") return null;
	if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
		return s.slice(1, -1);
	}
	if (/^-?\d+(?:\.\d+)?$/.test(s)) {
		return Number(s);
	}
	return s;
}

/**
 * Minimal deterministic YAML subset parser for `policy/policy.yaml` so the plugin needs
 * zero third-party runtime dependencies inside isolated Harbor Docker containers.
 * Supports maps, string/scalar lists (`- item`), comments, and quoted keys.
 */
export function parseSimpleYaml(text: string): Record<string, unknown> {
	const rawLines = text.split(/\r?\n/);
	const tokens: Array<{ indent: number; text: string }> = [];
	for (const raw of rawLines) {
		const cleaned = stripYamlComment(raw).replace(/\t/g, "  ");
		if (cleaned.trim().length === 0) continue;
		const indent = cleaned.length - cleaned.trimStart().length;
		tokens.push({ indent, text: cleaned.trim() });
	}

	let index = 0;

	function parseBlock(minIndent: number): unknown {
		if (index >= tokens.length) return {};
		if (tokens[index].text.startsWith("- ")) {
			const arr: unknown[] = [];
			const listIndent = tokens[index].indent;
			while (index < tokens.length && tokens[index].indent === listIndent && tokens[index].text.startsWith("- ")) {
				arr.push(parseScalar(tokens[index].text.slice(2)));
				index++;
			}
			return arr;
		}

		const obj: Record<string, unknown> = {};
		const blockIndent = tokens[index].indent;
		while (index < tokens.length && tokens[index].indent >= minIndent) {
			const tok = tokens[index];
			if (tok.indent < blockIndent) break;
			if (tok.indent > blockIndent) {
				throw new Error(`Unexpected YAML indentation near "${tok.text}"`);
			}
			const colonIdx = findKeyColon(tok.text);
			if (colonIdx === -1) {
				throw new Error(`Invalid YAML mapping line: "${tok.text}"`);
			}
			const rawKey = tok.text.slice(0, colonIdx).trim();
			const key = String(parseScalar(rawKey));
			const rest = tok.text.slice(colonIdx + 1).trim();
			index++;
			if (rest.length > 0) {
				obj[key] = parseScalar(rest);
			} else if (index < tokens.length && tokens[index].indent > blockIndent) {
				obj[key] = parseBlock(tokens[index].indent);
			} else {
				obj[key] = {};
			}
		}
		return obj;
	}

	return (parseBlock(0) ?? {}) as Record<string, unknown>;
}

function findKeyColon(line: string): number {
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === "'" && !inDouble) inSingle = !inSingle;
		else if (ch === '"' && !inSingle) inDouble = !inDouble;
		else if (ch === ":" && !inSingle && !inDouble) {
			if (i + 1 === line.length || line[i + 1] === " ") return i;
		}
	}
	return -1;
}

export function loadPolicyFromFile(policyPath: string): RoutingPolicy {
	const rawText = fs.readFileSync(policyPath, "utf8");
	const parsed = policyPath.endsWith(".json") ? JSON.parse(rawText) : parseSimpleYaml(rawText);
	return validatePolicy(parsed);
}

export function resolveDefaultPolicyPath(cwd: string, pluginDir: string): string {
	const envPath = process.env.PI_ROUTER_POLICY;
	if (envPath && fs.existsSync(envPath)) return envPath;
	const candidates = [
		path.resolve(cwd, "policy/policy.yaml"),
		path.resolve(pluginDir, "../../policy/policy.yaml"),
		path.resolve(pluginDir, "../policy/policy.yaml"),
	];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) return candidate;
	}
	throw new Error(`Routing policy file not found. Searched: ${candidates.join(", ")}`);
}

export function validatePolicy(raw: Record<string, unknown>): RoutingPolicy {
	const rawModels = (raw.models ?? {}) as Record<string, Record<string, unknown>>;
	const models: Record<string, ModelSpec> = {};
	for (const [key, m] of Object.entries(rawModels)) {
		models[key] = {
			key,
			provider: String(m.provider),
			modelId: String(m.model_id),
			tier: m.tier === "strong" ? "strong" : "cheap",
			defaultEffort: (m.default_effort as ReasoningEffort) ?? "medium",
			inputPer1mUsd: Number(m.input_per_1m_usd),
			outputPer1mUsd: Number(m.output_per_1m_usd),
			cacheReadPer1mUsd: Number(m.cache_read_per_1m_usd),
			cacheWritePer1mUsd: Number(m.cache_write_per_1m_usd),
			cacheTtlSec: Number(m.cache_ttl_sec),
			minCacheTokens: Number(m.min_cache_tokens),
			effortCachePreserving: Boolean(m.effort_cache_preserving),
		};
	}

	const strongModel = process.env.PI_ROUTER_STRONG_MODEL || String(raw.strong_model);
	const cheapModel = process.env.PI_ROUTER_CHEAP_MODEL || String(raw.cheap_model);
	if (!models[strongModel]) throw new Error(`strong_model "${strongModel}" is missing from policy.models`);
	if (!models[cheapModel]) throw new Error(`cheap_model "${cheapModel}" is missing from policy.models`);

	const stepUp = (raw.step_up ?? {}) as Record<string, unknown>;
	const stepDown = (raw.step_down ?? {}) as Record<string, unknown>;
	const noSwitch = (raw.no_switch ?? {}) as Record<string, unknown>;

	return {
		version: String(raw.version ?? "1.0.0"),
		defaultEngine: raw.default_engine === "hosted-llm" ? "hosted-llm" : "heuristic",
		strongModel,
		cheapModel,
		hostedClassifierModel: String(raw.hosted_classifier_model ?? "openrouter/typesafe/jev-1.13"),
		costCeilingUsdPerTask: Number(raw.cost_ceiling_usd_per_task ?? 1.5),
		latencyTargetMs: Number(raw.latency_target_ms ?? 8000),
		hostedEngineTimeoutMs: Number(raw.hosted_engine_timeout_ms ?? 2500),
		sensitivePaths: Array.isArray(raw.sensitive_paths) ? raw.sensitive_paths.map(String) : ["payments/", "auth/"],
		sensitiveMinTier: raw.sensitive_min_tier === "cheap" ? "cheap" : "strong",
		sensitiveMinEffort: (raw.sensitive_min_effort as ReasoningEffort) ?? "medium",
		models,
		stepUp: {
			consecutiveToolErrors: Number(stepUp.consecutive_tool_errors ?? 2),
			failedTestCommands: Number(stepUp.failed_test_commands ?? 1),
			repeatedSameRegionEdits: Number(stepUp.repeated_same_region_edits ?? 2),
			turnsWithoutProgress: Number(stepUp.turns_without_progress ?? 3),
			targetEffort: (stepUp.target_effort as ReasoningEffort) ?? "high",
		},
		stepDown: {
			consecutivePassingChecks: Number(stepDown.consecutive_passing_checks ?? 1),
			minTurnsSinceError: Number(stepDown.min_turns_since_error ?? 2),
			expectedRemainingCalls: Number(stepDown.expected_remaining_calls ?? 4),
			targetEffort: (stepDown.target_effort as ReasoningEffort) ?? "low",
		},
		noSwitch: {
			minTurnsBetweenSwitches: Number(noSwitch.min_turns_between_switches ?? 2),
			warmCacheSwitchPenaltyMaxRatio: Number(noSwitch.warm_cache_switch_penalty_max_ratio ?? 1.15),
			preserveWarmCacheEffortOnNonPreservingProviders: Boolean(
				noSwitch.preserve_warm_cache_effort_on_non_preserving_providers ?? true,
			),
			budgetHardStopRatio: Number(noSwitch.budget_hard_stop_ratio ?? 0.9),
		},
	};
}

export function matchSensitivePath(paths: readonly string[], sensitivePrefixes: readonly string[]): string | null {
	for (const p of paths) {
		const norm = p.replace(/\\/g, "/").replace(/^\.\//, "");
		for (const prefix of sensitivePrefixes) {
			const cleanPrefix = prefix.replace(/^\//, "");
			if (norm.startsWith(cleanPrefix) || norm.includes(`/${cleanPrefix}`)) {
				return norm;
			}
		}
	}
	return null;
}

/**
 * Policy governance layer. Always runs AFTER the decision engine produces its advisory suggestion.
 * Floors, ceilings, step-up triggers, and cache-economics protection cannot be overridden by engine advice.
 */
export function evaluatePolicy(params: {
	policy: RoutingPolicy;
	suggestion: EngineSuggestion;
	signals: SessionSignals;
	currentModel: ModelSpec;
	currentEffort: ReasoningEffort;
	turnsSinceLastSwitch: number;
	tracker: CacheTracker;
	nowMs: number;
}): PolicyDecision {
	const { policy, suggestion, signals, currentModel, currentEffort, turnsSinceLastSwitch, tracker, nowMs } = params;
	const strong = policy.models[policy.strongModel];
	const cheap = policy.models[policy.cheapModel];

	let desiredTier: ModelTier = suggestion.suggestedTier;
	let desiredEffort: ReasoningEffort = suggestion.suggestedEffort;
	let ruleFired = `engine.${suggestion.engineId}`;
	let floorApplied = false;

	// 1. Step-up signals from the run itself override a cheap suggestion.
	const stepUpHit =
		signals.consecutiveToolErrors >= policy.stepUp.consecutiveToolErrors ||
		signals.failedTestCommands >= policy.stepUp.failedTestCommands ||
		signals.repeatedSameRegionEdits >= policy.stepUp.repeatedSameRegionEdits ||
		signals.turnsWithoutProgress >= policy.stepUp.turnsWithoutProgress;

	if (stepUpHit) {
		desiredTier = "strong";
		desiredEffort = maxEffort(desiredEffort, policy.stepUp.targetEffort);
		ruleFired = "step_up.run_signal";
	}

	// 2. Sensitive-path floor: strictly enforced AFTER engine advice; task text cannot bypass it.
	if (signals.sensitivePathHit) {
		floorApplied = true;
		if (policy.sensitiveMinTier === "strong") {
			desiredTier = "strong";
		}
		desiredEffort = maxEffort(desiredEffort, policy.sensitiveMinEffort);
		ruleFired = stepUpHit ? "floor.sensitive_path+step_up" : "floor.sensitive_path";
	}

	// 3. Budget ceiling guardrail (only downgrades when not protected by sensitive-path floor).
	const budgetRatio = policy.costCeilingUsdPerTask > 0 ? signals.cumulativeCostUsd / policy.costCeilingUsdPerTask : 0;
	if (!floorApplied && budgetRatio >= policy.noSwitch.budgetHardStopRatio) {
		desiredTier = "cheap";
		desiredEffort = "low";
		ruleFired = "ceiling.budget_hard_stop";
	}

	// 3b. Latency target: if the last call ran over latency_target_ms, lower reasoning effort to the
	// step-down effort. Never applies under a sensitive-path floor or a step-up, which need the effort.
	if (
		!floorApplied &&
		!stepUpHit &&
		signals.lastLatencyMs !== null &&
		signals.lastLatencyMs > policy.latencyTargetMs &&
		EFFORT_RANK[desiredEffort] > EFFORT_RANK[policy.stepDown.targetEffort]
	) {
		desiredEffort = policy.stepDown.targetEffort;
		if (ruleFired !== "ceiling.budget_hard_stop") ruleFired = "latency.over_target";
	}

	// 4. Step-down eligibility check when transitioning strong -> cheap mid-session.
	let targetModel = desiredTier === "strong" ? strong : cheap;
	let targetEffort = desiredEffort;

	if (
		currentModel.tier === "strong" &&
		targetModel.tier === "cheap" &&
		signals.level === "turn" &&
		signals.turnIndex > 0 &&
		budgetRatio < policy.noSwitch.budgetHardStopRatio
	) {
		const stepDownReady =
			signals.consecutivePassingChecks >= policy.stepDown.consecutivePassingChecks &&
			signals.turnsSinceLastError >= policy.stepDown.minTurnsSinceError;
		if (!stepDownReady && !signals.compactedSinceLastTurn) {
			targetModel = currentModel;
			targetEffort = currentEffort;
			ruleFired = "no_switch.step_down_unmet";
		}
	}

	// 5. Cooldown protection against thrashing between models.
	const emergencyOverride = floorApplied || stepUpHit || budgetRatio >= policy.noSwitch.budgetHardStopRatio;
	if (
		targetModel.key !== currentModel.key &&
		signals.level === "turn" &&
		signals.turnIndex > 0 &&
		!signals.compactedSinceLastTurn &&
		!emergencyOverride &&
		turnsSinceLastSwitch < policy.noSwitch.minTurnsBetweenSwitches
	) {
		targetModel = currentModel;
		targetEffort = currentEffort;
		ruleFired = "no_switch.cooldown";
	}

	// 6. Switch-cost economics check before committing a model or non-preserving effort change.
	let comparison = estimateStayVsSwitch({
		currentModel,
		currentEffort,
		targetModel,
		targetEffort,
		prefixTokens: signals.prefixTokens,
		level: signals.level,
		compactedSinceLastTurn: signals.compactedSinceLastTurn,
		tracker,
		nowMs,
	});

	// Block expensive non-emergency effort bumps on providers where effort breaks the warm cache.
	if (
		targetModel.key === currentModel.key &&
		targetEffort !== currentEffort &&
		!targetModel.effortCachePreserving &&
		policy.noSwitch.preserveWarmCacheEffortOnNonPreservingProviders &&
		comparison.stay.cacheWarm &&
		!floorApplied &&
		!stepUpHit
	) {
		targetEffort = currentEffort;
		ruleFired = "no_switch.effort_cache_protection";
		comparison = estimateStayVsSwitch({
			currentModel,
			currentEffort,
			targetModel,
			targetEffort,
			prefixTokens: signals.prefixTokens,
			level: signals.level,
			compactedSinceLastTurn: signals.compactedSinceLastTurn,
			tracker,
			nowMs,
		});
	}

	// Block non-emergency switches on warm sessions unless cold/compacted/subtask or amortized within expected remaining calls.
	if (
		targetModel.key !== currentModel.key &&
		signals.level === "turn" &&
		signals.turnIndex > 0 &&
		comparison.stay.cacheWarm &&
		!signals.compactedSinceLastTurn &&
		!emergencyOverride
	) {
		const exceedsImmediateRatio = comparison.switchRatio > policy.noSwitch.warmCacheSwitchPenaltyMaxRatio;
		const failsAmortization =
			comparison.amortizesWithinCalls === null || comparison.amortizesWithinCalls > policy.stepDown.expectedRemainingCalls;
		if (exceedsImmediateRatio && failsAmortization) {
			targetModel = currentModel;
			targetEffort = currentEffort;
			ruleFired = "no_switch.warm_cache_protection";
			comparison = estimateStayVsSwitch({
				currentModel,
				currentEffort,
				targetModel,
				targetEffort,
				prefixTokens: signals.prefixTokens,
				level: signals.level,
				compactedSinceLastTurn: signals.compactedSinceLastTurn,
				tracker,
				nowMs,
			});
		}
	}

	return {
		chosenModel: targetModel,
		chosenEffort: targetEffort,
		switchedModel: targetModel.key !== currentModel.key,
		switchedEffort: targetEffort !== currentEffort,
		ruleFired,
		floorApplied,
		stayVsSwitch: comparison,
	};
}
