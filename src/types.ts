export type ModelTier = "strong" | "cheap";
export type ReasoningEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
export type RoutingLevel = "turn" | "subtask";

export interface ModelSpec {
	/** Canonical key: "<provider>/<model_id>" */
	key: string;
	provider: string;
	modelId: string;
	tier: ModelTier;
	defaultEffort: ReasoningEffort;
	inputPer1mUsd: number;
	outputPer1mUsd: number;
	cacheReadPer1mUsd: number;
	cacheWritePer1mUsd: number;
	cacheTtlSec: number;
	minCacheTokens: number;
	/** Whether changing thinking/reasoning effort preserves provider prompt cache. */
	effortCachePreserving: boolean;
}

export interface RoutingPolicy {
	version: string;
	defaultEngine: "heuristic" | "hosted-llm";
	strongModel: string;
	cheapModel: string;
	hostedClassifierModel: string;
	costCeilingUsdPerTask: number;
	latencyTargetMs: number;
	hostedEngineTimeoutMs: number;
	sensitivePaths: string[];
	sensitiveMinTier: ModelTier;
	sensitiveMinEffort: ReasoningEffort;
	models: Record<string, ModelSpec>;
	stepUp: {
		consecutiveToolErrors: number;
		failedTestCommands: number;
		repeatedSameRegionEdits: number;
		turnsWithoutProgress: number;
		targetEffort: ReasoningEffort;
	};
	stepDown: {
		consecutivePassingChecks: number;
		minTurnsSinceError: number;
		expectedRemainingCalls: number;
		targetEffort: ReasoningEffort;
	};
	noSwitch: {
		minTurnsBetweenSwitches: number;
		warmCacheSwitchPenaltyMaxRatio: number;
		preserveWarmCacheEffortOnNonPreservingProviders: boolean;
		budgetHardStopRatio: number;
	};
}

export interface SessionSignals {
	turnIndex: number;
	level: RoutingLevel;
	prefixTokens: number;
	lastUserPrompt: string;
	touchedFiles: string[];
	sensitivePathHit: string | null;
	consecutiveToolErrors: number;
	failedTestCommands: number;
	consecutivePassingChecks: number;
	turnsSinceLastError: number;
	repeatedSameRegionEdits: number;
	turnsWithoutProgress: number;
	compactedSinceLastTurn: boolean;
	cumulativeCostUsd: number;
	lastLatencyMs: number | null;
	rateLimitCount429: number;
	subtaskSpec?: {
		goal: string;
		targetFiles: string[];
		constraints: string[];
	};
}

export interface EngineSuggestion {
	engineId: string;
	suggestedTier: ModelTier;
	suggestedEffort: ReasoningEffort;
	confidence: number;
	reason: string;
	latencyMs: number;
	fallbackUsed?: boolean;
	rawModel?: string;
}

export interface ModelCacheState {
	modelKey: string;
	effort: ReasoningEffort;
	cachedTokens: number;
	lastCallAtMs: number;
}

export interface CallCostEstimate {
	modelKey: string;
	effort: ReasoningEffort;
	prefixTokens: number;
	expectedOutputTokens: number;
	cacheWarm: boolean;
	cachedTokensReused: number;
	uncachedInputTokens: number;
	cacheWriteTokens: number;
	estimatedUsd: number;
	breakdown: {
		cachedReadUsd: number;
		uncachedInputUsd: number;
		cacheWriteUsd: number;
		outputUsd: number;
	};
}

export interface StayVsSwitchComparison {
	stay: CallCostEstimate;
	switchToTarget: CallCostEstimate;
	switchDeltaUsd: number;
	switchRatio: number;
	amortizesWithinCalls: number | null;
	cacheResetReason: "none" | "cold_ttl" | "compaction" | "subtask" | "first_call" | "effort_invalidation" | "model_change";
}

export interface PolicyDecision {
	chosenModel: ModelSpec;
	chosenEffort: ReasoningEffort;
	switchedModel: boolean;
	switchedEffort: boolean;
	ruleFired: string;
	floorApplied: boolean;
	stayVsSwitch: StayVsSwitchComparison;
}

export interface ActualUsageReport {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	costUsd: number;
	latencyMs: number;
	stopReason: string;
}

export interface DecisionRecord {
	type: "decision";
	timestamp: string;
	runId: string;
	sessionId: string;
	turnIndex: number;
	level: RoutingLevel;
	routingEnabled: boolean;
	engineId: string;
	engineInputs: SessionSignals;
	engineOutput: EngineSuggestion;
	policyVersion: string;
	policyRuleFired: string;
	floorApplied: boolean;
	previousModel: string | null;
	chosenModel: string;
	previousEffort: ReasoningEffort | null;
	chosenEffort: ReasoningEffort;
	switched: boolean;
	stayEstimate: CallCostEstimate;
	switchEstimate: CallCostEstimate;
	cacheResetReason: StayVsSwitchComparison["cacheResetReason"];
	actualUsage?: ActualUsageReport;
	estimationErrorUsd?: number;
}

export interface TaskOutcomeRecord {
	type: "outcome";
	timestamp: string;
	runId: string;
	sessionId: string;
	taskStatus: "settled" | "error" | "aborted" | "shutdown";
	totalCalls: number;
	switches: number;
	totalCostUsd: number;
	estimatedPinnedStrongCostUsd: number;
	estimatedSavingsUsd: number;
	totalInputTokens: number;
	totalCacheReadTokens: number;
	totalCacheWriteTokens: number;
	totalOutputTokens: number;
	cacheHitRate: number;
	medianLatencyMs: number;
	modelMix: Record<string, number>;
	rateLimitEvents429: number;
}
