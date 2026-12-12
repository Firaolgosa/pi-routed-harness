import type {
	ActualUsageReport,
	CallCostEstimate,
	ModelCacheState,
	ModelSpec,
	ReasoningEffort,
	RoutingLevel,
	StayVsSwitchComparison,
} from "./types.ts";

const DEFAULT_EXPECTED_OUTPUT_TOKENS = 600;

/**
 * Tracks provider prompt-cache warmth per model across turns and compaction boundaries.
 * Pi's compaction rewrites earlier history, resetting all models' caches to zero.
 */
export class CacheTracker {
	private readonly states = new Map<string, ModelCacheState>();

	isWarm(model: ModelSpec, effort: ReasoningEffort, nowMs: number): boolean {
		const state = this.states.get(model.key);
		if (!state || state.cachedTokens < model.minCacheTokens) {
			return false;
		}
		if (nowMs - state.lastCallAtMs > model.cacheTtlSec * 1000) {
			return false;
		}
		if (!model.effortCachePreserving && state.effort !== effort) {
			return false;
		}
		return true;
	}

	getCachedTokens(model: ModelSpec, effort: ReasoningEffort, nowMs: number): number {
		if (!this.isWarm(model, effort, nowMs)) {
			return 0;
		}
		return this.states.get(model.key)?.cachedTokens ?? 0;
	}

	recordCall(model: ModelSpec, effort: ReasoningEffort, totalPrefixTokens: number, nowMs: number): void {
		this.states.set(model.key, {
			modelKey: model.key,
			effort,
			cachedTokens: totalPrefixTokens,
			lastCallAtMs: nowMs,
		});
	}

	resetAll(): void {
		this.states.clear();
	}

	snapshot(): Record<string, ModelCacheState> {
		return Object.fromEntries(this.states.entries());
	}
}

export function estimateCallCost(
	model: ModelSpec,
	effort: ReasoningEffort,
	prefixTokens: number,
	cachedTokensReused: number,
	expectedOutputTokens: number = DEFAULT_EXPECTED_OUTPUT_TOKENS,
): CallCostEstimate {
	const safePrefix = Math.max(0, Math.round(prefixTokens));
	const usableCached = cachedTokensReused >= model.minCacheTokens ? Math.min(safePrefix, cachedTokensReused) : 0;
	const newTokens = Math.max(0, safePrefix - usableCached);

	// Providers write the full prefix on a cold call (if >= minCacheTokens) or only the tail delta on a warm call.
	// Only providers with a priced cache write (cache_write_per_1m_usd > 0) bill those tokens as writes.
	// Implicit caches (Gemini, OpenRouter's DeepSeek) have no write fee and bill new tokens as ordinary
	// input, so pricing them at a $0 write rate would make a cold switch look free.
	const cacheEligible = safePrefix >= model.minCacheTokens;
	const writesBilled = model.cacheWritePer1mUsd > 0;
	const cacheWriteTokens = cacheEligible && writesBilled ? newTokens : 0;
	const uncachedInputTokens = newTokens - cacheWriteTokens;

	const cachedReadUsd = (usableCached / 1_000_000) * model.cacheReadPer1mUsd;
	const cacheWriteUsd = (cacheWriteTokens / 1_000_000) * model.cacheWritePer1mUsd;
	const uncachedInputUsd = (uncachedInputTokens / 1_000_000) * model.inputPer1mUsd;
	const outputUsd = (expectedOutputTokens / 1_000_000) * model.outputPer1mUsd;
	const estimatedUsd = cachedReadUsd + cacheWriteUsd + uncachedInputUsd + outputUsd;

	return {
		modelKey: model.key,
		effort,
		prefixTokens: safePrefix,
		expectedOutputTokens,
		cacheWarm: usableCached > 0,
		cachedTokensReused: usableCached,
		uncachedInputTokens,
		cacheWriteTokens,
		estimatedUsd,
		breakdown: {
			cachedReadUsd,
			uncachedInputUsd,
			cacheWriteUsd,
			outputUsd,
		},
	};
}

/**
 * Compare staying on the current model/effort vs switching to a candidate model/effort.
 * Explicitly prices the cold cache write on the target model against warm re-read on stay.
 */
export function estimateStayVsSwitch(params: {
	currentModel: ModelSpec;
	currentEffort: ReasoningEffort;
	targetModel: ModelSpec;
	targetEffort: ReasoningEffort;
	prefixTokens: number;
	level: RoutingLevel;
	compactedSinceLastTurn: boolean;
	tracker: CacheTracker;
	nowMs: number;
	expectedOutputTokens?: number;
}): StayVsSwitchComparison {
	const {
		currentModel,
		currentEffort,
		targetModel,
		targetEffort,
		prefixTokens,
		level,
		compactedSinceLastTurn,
		tracker,
		nowMs,
		expectedOutputTokens = DEFAULT_EXPECTED_OUTPUT_TOKENS,
	} = params;

	const stayCached =
		level === "subtask" || compactedSinceLastTurn ? 0 : tracker.getCachedTokens(currentModel, currentEffort, nowMs);
	const stay = estimateCallCost(currentModel, currentEffort, prefixTokens, stayCached, expectedOutputTokens);

	const targetCached =
		level === "subtask" || compactedSinceLastTurn ? 0 : tracker.getCachedTokens(targetModel, targetEffort, nowMs);
	const switchToTarget = estimateCallCost(targetModel, targetEffort, prefixTokens, targetCached, expectedOutputTokens);

	let cacheResetReason: StayVsSwitchComparison["cacheResetReason"] = "none";
	if (level === "subtask") {
		cacheResetReason = "subtask";
	} else if (compactedSinceLastTurn) {
		cacheResetReason = "compaction";
	} else if (currentModel.key !== targetModel.key) {
		cacheResetReason = targetCached === 0 ? "model_change" : "none";
	} else if (currentEffort !== targetEffort && !targetModel.effortCachePreserving) {
		cacheResetReason = "effort_invalidation";
	} else if (!stay.cacheWarm) {
		cacheResetReason = prefixTokens === 0 ? "first_call" : "cold_ttl";
	}

	const switchDeltaUsd = switchToTarget.estimatedUsd - stay.estimatedUsd;
	const switchRatio = stay.estimatedUsd > 0 ? switchToTarget.estimatedUsd / stay.estimatedUsd : 1;

	// Approximate per-call steady-state warm savings if staying vs target after cache warms up.
	let amortizesWithinCalls: number | null = null;
	if (currentModel.key !== targetModel.key && prefixTokens >= targetModel.minCacheTokens) {
		const steadyStay = estimateCallCost(currentModel, currentEffort, prefixTokens, prefixTokens, expectedOutputTokens);
		const steadyTarget = estimateCallCost(targetModel, targetEffort, prefixTokens, prefixTokens, expectedOutputTokens);
		const perCallSavings = steadyStay.estimatedUsd - steadyTarget.estimatedUsd;
		if (perCallSavings > 0 && switchDeltaUsd > 0) {
			amortizesWithinCalls = Math.ceil(switchDeltaUsd / perCallSavings);
		} else if (switchDeltaUsd <= 0) {
			amortizesWithinCalls = 1;
		}
	}

	return {
		stay,
		switchToTarget,
		switchDeltaUsd,
		switchRatio,
		amortizesWithinCalls,
		cacheResetReason,
	};
}

export function computeActualUsageCostUsd(model: ModelSpec, usage: Pick<ActualUsageReport, "input" | "output" | "cacheRead" | "cacheWrite">): number {
	return (
		(usage.input / 1_000_000) * model.inputPer1mUsd +
		(usage.cacheRead / 1_000_000) * model.cacheReadPer1mUsd +
		(usage.cacheWrite / 1_000_000) * model.cacheWritePer1mUsd +
		(usage.output / 1_000_000) * model.outputPer1mUsd
	);
}

export function computeCacheHitRate(cacheRead: number, input: number, cacheWrite: number): number {
	const denom = cacheRead + input + cacheWrite;
	return denom > 0 ? cacheRead / denom : 0;
}
