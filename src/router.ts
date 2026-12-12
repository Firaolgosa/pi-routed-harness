import { CacheTracker, computeActualUsageCostUsd } from "./estimator.ts";
import { HeuristicFeatureEngine } from "./engines/heuristic.ts";
import { HostedLlmEngine } from "./engines/hosted-llm.ts";
import type { DecisionEngine, EngineContext } from "./engines/interface.ts";
import { evaluatePolicy } from "./policy.ts";
import { buildSessionSignals, createSignalTrackerState, onTurnCompleted, recordToolSignal, type SignalTrackerState } from "./signals.ts";
import type { TraceRecorder } from "./trace.ts";
import type {
	ActualUsageReport,
	DecisionRecord,
	EngineSuggestion,
	ModelSpec,
	PolicyDecision,
	ReasoningEffort,
	RoutingLevel,
	RoutingPolicy,
	SessionSignals,
} from "./types.ts";

/**
 * Coordinates decision engines, policy governance, cache tracking, and trace recording
 * across both per-turn routing and fresh-context subtask routing.
 */
export class RoutedHarnessController {
	readonly policy: RoutingPolicy;
	readonly cacheTracker = new CacheTracker();
	readonly signalState: SignalTrackerState = createSignalTrackerState();
	private readonly engines: Record<"heuristic" | "hosted-llm", DecisionEngine>;
	private activeEngineId: "heuristic" | "hosted-llm";
	private routingEnabled: boolean;
	private currentModel: ModelSpec;
	private currentEffort: ReasoningEffort;
	private lastSwitchTurnIndex: number = -99;
	private currentCallStartMs: number = 0;

	constructor(params: {
		policy: RoutingPolicy;
		traceRecorder: TraceRecorder;
		engineOverride?: "heuristic" | "hosted-llm";
		routingEnabled?: boolean;
		hostedEngine?: DecisionEngine;
		heuristicEngine?: DecisionEngine;
	}) {
		this.policy = params.policy;
		this.traceRecorder = params.traceRecorder;
		this.engines = {
			heuristic: params.heuristicEngine ?? new HeuristicFeatureEngine(),
			"hosted-llm": params.hostedEngine ?? new HostedLlmEngine(),
		};
		this.activeEngineId = params.engineOverride ?? params.policy.defaultEngine;
		this.routingEnabled = params.routingEnabled ?? true;
		this.currentModel = this.policy.models[this.policy.strongModel];
		this.currentEffort = this.currentModel.defaultEffort;
	}

	readonly traceRecorder: TraceRecorder;

	getActiveEngineId(): "heuristic" | "hosted-llm" {
		return this.activeEngineId;
	}

	setActiveEngine(engineId: "heuristic" | "hosted-llm"): void {
		this.activeEngineId = engineId;
	}

	isRoutingEnabled(): boolean {
		return this.routingEnabled;
	}

	setRoutingEnabled(enabled: boolean): void {
		this.routingEnabled = enabled;
		if (!enabled) {
			const pinned = this.policy.models[this.policy.strongModel];
			this.currentModel = pinned;
			this.currentEffort = pinned.defaultEffort;
		}
	}

	getCurrentSelection(): { model: ModelSpec; effort: ReasoningEffort } {
		return { model: this.currentModel, effort: this.currentEffort };
	}

	onCompaction(): void {
		this.cacheTracker.resetAll();
		this.signalState.compactedSinceLastTurn = true;
	}

	onToolEnd(toolName: string, args: Record<string, unknown> | undefined, isError: boolean): void {
		recordToolSignal(this.signalState, toolName, args, isError);
	}

	onRateLimitResponse(status: number): void {
		if (status === 429) {
			this.signalState.rateLimitCount429++;
		}
	}

	async routeStep(params: {
		level: RoutingLevel;
		prefixTokens: number;
		userPrompt?: string;
		subtaskSpec?: SessionSignals["subtaskSpec"];
		extensionContext?: EngineContext["extensionContext"];
		signal?: AbortSignal;
		nowMs?: number;
	}): Promise<{ decision: PolicyDecision; record: DecisionRecord }> {
		const nowMs = params.nowMs ?? Date.now();
		if (params.userPrompt !== undefined) {
			this.signalState.lastUserPrompt = params.userPrompt;
		}

		const signals = buildSessionSignals({
			state: this.signalState,
			sensitivePrefixes: this.policy.sensitivePaths,
			prefixTokens: params.prefixTokens,
			level: params.level,
			subtaskSpec: params.subtaskSpec,
		});

		const previousModel = this.currentModel;
		const previousEffort = this.currentEffort;
		const strong = this.policy.models[this.policy.strongModel];

		let suggestion: EngineSuggestion;
		let decision: PolicyDecision;

		if (!this.routingEnabled) {
			suggestion = {
				engineId: "kill-switch",
				suggestedTier: "strong",
				suggestedEffort: strong.defaultEffort,
				confidence: 1,
				reason: "routing disabled; pinned to Configuration A strong model",
				latencyMs: 0,
			};
			decision = evaluatePolicy({
				policy: this.policy,
				suggestion,
				signals,
				currentModel: strong,
				currentEffort: strong.defaultEffort,
				turnsSinceLastSwitch: 99,
				tracker: this.cacheTracker,
				nowMs,
			});
			decision.chosenModel = strong;
			decision.chosenEffort = strong.defaultEffort;
			decision.switchedModel = previousModel.key !== strong.key;
			decision.switchedEffort = previousEffort !== strong.defaultEffort;
			decision.ruleFired = "kill_switch.pinned_strong";
		} else {
			const engine = this.engines[this.activeEngineId];
			suggestion = await engine.suggest(signals, {
				policy: this.policy,
				extensionContext: params.extensionContext,
				signal: params.signal,
			});
			decision = evaluatePolicy({
				policy: this.policy,
				suggestion,
				signals,
				currentModel: previousModel,
				currentEffort: previousEffort,
				turnsSinceLastSwitch: this.signalState.turnIndex - this.lastSwitchTurnIndex,
				tracker: this.cacheTracker,
				nowMs,
			});
		}

		const switched = decision.switchedModel || decision.switchedEffort;
		if (params.level === "turn") {
			if (decision.switchedModel) {
				this.lastSwitchTurnIndex = this.signalState.turnIndex;
			}
			this.currentModel = decision.chosenModel;
			this.currentEffort = decision.chosenEffort;
			this.currentCallStartMs = nowMs;
		}

		const record: DecisionRecord = {
			type: "decision",
			timestamp: new Date(nowMs).toISOString(),
			runId: this.traceRecorder.runId,
			sessionId: this.traceRecorder.sessionId,
			turnIndex: this.signalState.turnIndex,
			level: params.level,
			routingEnabled: this.routingEnabled,
			engineId: this.routingEnabled ? this.activeEngineId : "kill-switch",
			engineInputs: signals,
			engineOutput: suggestion,
			policyVersion: this.policy.version,
			policyRuleFired: decision.ruleFired,
			floorApplied: decision.floorApplied,
			previousModel: previousModel.key,
			chosenModel: decision.chosenModel.key,
			previousEffort,
			chosenEffort: decision.chosenEffort,
			switched,
			stayEstimate: decision.stayVsSwitch.stay,
			switchEstimate: decision.stayVsSwitch.switchToTarget,
			cacheResetReason: decision.stayVsSwitch.cacheResetReason,
		};

		if (params.level === "turn") {
			this.traceRecorder.recordPendingDecision(record);
		}
		return { decision, record };
	}

	recordAssistantUsage(params: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		totalTokens: number;
		providerCostTotal?: number;
		stopReason: string;
		nowMs?: number;
	}): DecisionRecord | null {
		const nowMs = params.nowMs ?? Date.now();
		const latencyMs = this.currentCallStartMs > 0 ? Math.max(0, nowMs - this.currentCallStartMs) : 0;
		this.signalState.lastLatencyMs = latencyMs;

		const computedCost = computeActualUsageCostUsd(this.currentModel, {
			input: params.input,
			output: params.output,
			cacheRead: params.cacheRead,
			cacheWrite: params.cacheWrite,
		});
		const costUsd = params.providerCostTotal && params.providerCostTotal > 0 ? params.providerCostTotal : computedCost;
		this.signalState.cumulativeCostUsd += costUsd;

		const cachedPrefixAfterCall = params.input + params.cacheRead + params.cacheWrite;
		if (cachedPrefixAfterCall > 0) {
			this.cacheTracker.recordCall(this.currentModel, this.currentEffort, cachedPrefixAfterCall, nowMs);
		}

		const usage: ActualUsageReport = {
			input: params.input,
			output: params.output,
			cacheRead: params.cacheRead,
			cacheWrite: params.cacheWrite,
			totalTokens: params.totalTokens,
			costUsd: Number(costUsd.toFixed(6)),
			latencyMs,
			stopReason: params.stopReason,
		};
		return this.traceRecorder.finalizeLatestUsage(usage);
	}

	onTurnEnd(): void {
		onTurnCompleted(this.signalState);
	}

	formatPlainExplanation(limit: number = 5): string {
		const records = this.traceRecorder.getLatestDecisions(limit);
		if (records.length === 0) {
			return [
				`Routing: ${this.routingEnabled ? "ON" : "OFF (pinned strong)"} | Engine: ${this.activeEngineId} | Policy: v${this.policy.version}`,
				`Active model: ${this.currentModel.key} (effort: ${this.currentEffort})`,
				"No routing decisions recorded yet in this session.",
			].join("\n");
		}

		const lines = [
			`Routing: ${this.routingEnabled ? "ON" : "OFF (pinned strong)"} | Engine: ${this.activeEngineId} | Policy: v${this.policy.version}`,
			`Current: ${this.currentModel.key} (effort: ${this.currentEffort}) | Spend so far: $${this.signalState.cumulativeCostUsd.toFixed(4)} / $${this.policy.costCeilingUsdPerTask.toFixed(2)}`,
			"Latest decisions:",
		];
		for (const r of records) {
			const actualStr = r.actualUsage
				? `actual=$${r.actualUsage.costUsd.toFixed(4)} (cacheRead=${r.actualUsage.cacheRead}, cacheWrite=${r.actualUsage.cacheWrite})`
				: "actual=pending";
			lines.push(
				`  [t${r.turnIndex} ${r.level}] ${r.chosenModel}:${r.chosenEffort} via ${r.policyRuleFired}` +
					` | stayEst=$${r.stayEstimate.estimatedUsd.toFixed(4)} switchEst=$${r.switchEstimate.estimatedUsd.toFixed(4)}` +
					` | ${actualStr} | engine="${r.engineOutput.reason}"`,
			);
		}
		return lines.join("\n");
	}
}
