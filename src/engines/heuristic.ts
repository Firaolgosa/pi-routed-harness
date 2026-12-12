import type { EngineSuggestion, ModelTier, ReasoningEffort, SessionSignals } from "../types.ts";
import type { DecisionEngine, EngineContext } from "./interface.ts";

function sigmoid(x: number): number {
	return 1 / (1 + Math.exp(-x));
}

const COMPLEX_TASK_WORDS =
	/\b(race|deadlock|concurrency|security|migration|refactor|architecture|cross-cutting|regression|flaky|memory leak|typecheck)\b/i;
const SIMPLE_TASK_WORDS =
	/\b(typo|rename|format|docstring|comment|read|list|check|grep|status|print)\b/i;

/**
 * Zero-LLM decision engine combining deterministic run features with a lightweight logistic complexity score.
 */
export class HeuristicFeatureEngine implements DecisionEngine {
	readonly id = "heuristic" as const;

	async suggest(signals: SessionSignals, _ctx: EngineContext): Promise<EngineSuggestion> {
		const start = performance.now();

		// Weighted feature logit calibrated so cold exploration/subtasks default cheap unless complexity signals fire.
		let logit = -0.35;
		const reasons: string[] = [];

		if (signals.level === "subtask") {
			logit -= 0.45;
			reasons.push("isolated_subtask");
		}
		if (signals.turnIndex === 0 && signals.prefixTokens < 16_000) {
			logit -= 0.25;
			reasons.push("opening_turn");
		}
		if (signals.failedTestCommands > 0) {
			logit += 1.4;
			reasons.push(`failed_tests=${signals.failedTestCommands}`);
		}
		if (signals.consecutiveToolErrors > 0) {
			logit += 0.9 * signals.consecutiveToolErrors;
			reasons.push(`tool_errors=${signals.consecutiveToolErrors}`);
		}
		if (signals.repeatedSameRegionEdits >= 2) {
			logit += 1.1;
			reasons.push(`repeat_edits=${signals.repeatedSameRegionEdits}`);
		}
		if (signals.turnsWithoutProgress >= 2) {
			logit += 0.8;
			reasons.push(`stagnant_turns=${signals.turnsWithoutProgress}`);
		}
		if (signals.consecutivePassingChecks > 0 && signals.turnsSinceLastError >= 2) {
			logit -= 1.0;
			reasons.push("checks_passing");
		}

		const promptText = signals.subtaskSpec?.goal || signals.lastUserPrompt;
		if (COMPLEX_TASK_WORDS.test(promptText)) {
			logit += 0.75;
			reasons.push("complex_keywords");
		} else if (SIMPLE_TASK_WORDS.test(promptText) && signals.failedTestCommands === 0) {
			logit -= 0.55;
			reasons.push("simple_keywords");
		}

		if (signals.sensitivePathHit) {
			logit += 1.25;
			reasons.push(`sensitive=${signals.sensitivePathHit}`);
		}

		const probStrong = sigmoid(logit);
		const suggestedTier: ModelTier = probStrong >= 0.5 ? "strong" : "cheap";
		let suggestedEffort: ReasoningEffort = "low";
		if (suggestedTier === "strong") {
			suggestedEffort = probStrong >= 0.78 ? "high" : "medium";
		}

		const confidence = Number(Math.max(probStrong, 1 - probStrong).toFixed(4));
		return {
			engineId: this.id,
			suggestedTier,
			suggestedEffort,
			confidence,
			reason: reasons.length > 0 ? reasons.join(", ") : "baseline_features",
			latencyMs: Math.round(performance.now() - start),
		};
	}
}
