import * as fs from "node:fs";
import * as path from "node:path";
import { computeActualUsageCostUsd, computeCacheHitRate } from "./estimator.ts";
import type { ActualUsageReport, DecisionRecord, ModelSpec, RoutingPolicy, TaskOutcomeRecord } from "./types.ts";

/**
 * Buffers per-call decision records until provider usage arrives on `message_end`,
 * then emits one complete JSONL record per decision plus a final outcome/receipt record.
 */
export class TraceRecorder {
	readonly traceFilePath: string;
	readonly runId: string;
	readonly sessionId: string;
	private readonly records: DecisionRecord[] = [];
	private pendingDecision: DecisionRecord | null = null;
	private readonly latenciesMs: number[] = [];

	constructor(traceDir: string, runId: string, sessionId: string) {
		this.runId = runId;
		this.sessionId = sessionId;
		fs.mkdirSync(traceDir, { recursive: true });
		const safeSession = sessionId.replace(/[^A-Za-z0-9_.-]/g, "_");
		this.traceFilePath = path.join(traceDir, `${runId}_${safeSession}.jsonl`);
	}

	recordPendingDecision(decision: DecisionRecord): void {
		if (this.pendingDecision) {
			this.records.push(this.pendingDecision);
			this.appendJsonl(this.pendingDecision);
		}
		this.pendingDecision = decision;
	}

	finalizeLatestUsage(usage: ActualUsageReport): DecisionRecord | null {
		if (!this.pendingDecision) return null;
		this.pendingDecision.actualUsage = usage;
		this.pendingDecision.estimationErrorUsd = Number(
			(this.pendingDecision.switchEstimate.estimatedUsd - usage.costUsd).toFixed(8),
		);
		if (usage.latencyMs > 0) {
			this.latenciesMs.push(usage.latencyMs);
		}
		const completed = this.pendingDecision;
		this.records.push(completed);
		this.appendJsonl(completed);
		this.pendingDecision = null;
		return completed;
	}

	recordCompletedSubtask(decision: DecisionRecord): void {
		this.records.push(decision);
		this.appendJsonl(decision);
	}

	flushPending(): void {
		if (this.pendingDecision) {
			this.records.push(this.pendingDecision);
			this.appendJsonl(this.pendingDecision);
			this.pendingDecision = null;
		}
	}

	getLatestDecisions(limit: number = 5): DecisionRecord[] {
		const all = this.pendingDecision ? [...this.records, this.pendingDecision] : this.records;
		return all.slice(-limit);
	}

	buildOutcome(policy: RoutingPolicy, taskStatus: TaskOutcomeRecord["taskStatus"], rateLimitEvents429: number): TaskOutcomeRecord {
		this.flushPending();
		const strongSpec: ModelSpec = policy.models[policy.strongModel];

		let switches = 0;
		let totalCostUsd = 0;
		let estimatedPinnedStrongCostUsd = 0;
		let totalInputTokens = 0;
		let totalCacheReadTokens = 0;
		let totalCacheWriteTokens = 0;
		let totalOutputTokens = 0;
		const modelMix: Record<string, number> = {};

		for (let i = 0; i < this.records.length; i++) {
			const rec = this.records[i];
			if (rec.switched && i > 0) switches++;
			modelMix[rec.chosenModel] = (modelMix[rec.chosenModel] ?? 0) + 1;

			if (rec.actualUsage) {
				totalCostUsd += rec.actualUsage.costUsd;
				totalInputTokens += rec.actualUsage.input;
				totalCacheReadTokens += rec.actualUsage.cacheRead;
				totalCacheWriteTokens += rec.actualUsage.cacheWrite;
				totalOutputTokens += rec.actualUsage.output;

				// Estimate counterfactual Configuration A cost (pinned to strong model at same observed token counts).
				const pinnedStrongUsd = computeActualUsageCostUsd(strongSpec, {
					input: rec.actualUsage.input,
					output: rec.actualUsage.output,
					cacheRead: rec.actualUsage.cacheRead,
					cacheWrite: rec.actualUsage.cacheWrite,
				});
				estimatedPinnedStrongCostUsd += pinnedStrongUsd;
			} else {
				const spec = policy.models[rec.chosenModel] ?? strongSpec;
				const chosenEst = rec.chosenModel === rec.previousModel ? rec.stayEstimate : rec.switchEstimate;
				totalCostUsd += chosenEst.estimatedUsd;
				estimatedPinnedStrongCostUsd +=
					((chosenEst.cachedTokensReused / 1_000_000) * strongSpec.cacheReadPer1mUsd) +
					((chosenEst.cacheWriteTokens / 1_000_000) * strongSpec.cacheWritePer1mUsd) +
					((chosenEst.uncachedInputTokens / 1_000_000) * strongSpec.inputPer1mUsd) +
					((chosenEst.expectedOutputTokens / 1_000_000) * strongSpec.outputPer1mUsd);
				void spec;
			}
		}

		const sortedLatencies = [...this.latenciesMs].sort((a, b) => a - b);
		const medianLatencyMs =
			sortedLatencies.length > 0 ? sortedLatencies[Math.floor(sortedLatencies.length / 2)] : 0;

		return {
			type: "outcome",
			timestamp: new Date().toISOString(),
			runId: this.runId,
			sessionId: this.sessionId,
			taskStatus,
			totalCalls: this.records.length,
			switches,
			totalCostUsd: Number(totalCostUsd.toFixed(6)),
			estimatedPinnedStrongCostUsd: Number(estimatedPinnedStrongCostUsd.toFixed(6)),
			estimatedSavingsUsd: Number((estimatedPinnedStrongCostUsd - totalCostUsd).toFixed(6)),
			totalInputTokens,
			totalCacheReadTokens,
			totalCacheWriteTokens,
			totalOutputTokens,
			cacheHitRate: Number(computeCacheHitRate(totalCacheReadTokens, totalInputTokens, totalCacheWriteTokens).toFixed(4)),
			medianLatencyMs,
			modelMix,
			rateLimitEvents429,
		};
	}

	writeOutcome(policy: RoutingPolicy, taskStatus: TaskOutcomeRecord["taskStatus"], rateLimitEvents429: number): TaskOutcomeRecord {
		const outcome = this.buildOutcome(policy, taskStatus, rateLimitEvents429);
		this.appendJsonl(outcome);
		return outcome;
	}

	formatReceipt(outcome: TaskOutcomeRecord, strongModelKey: string): string {
		const mixParts = Object.entries(outcome.modelMix)
			.map(([k, count]) => `${k} (${count} calls)`)
			.join(", ");
		const hitPct = (outcome.cacheHitRate * 100).toFixed(1);
		const savingsSign = outcome.estimatedSavingsUsd >= 0 ? "saved" : "extra";
		return [
			`--- Routed Harness Receipt (${outcome.runId}) ---`,
			`Model mix: ${mixParts || "none"} | Switches: ${outcome.switches}`,
			`Tokens: in=${outcome.totalInputTokens} cacheRead=${outcome.totalCacheReadTokens} cacheWrite=${outcome.totalCacheWriteTokens} out=${outcome.totalOutputTokens} | Cache hit: ${hitPct}%`,
			`Actual total cost: $${outcome.totalCostUsd.toFixed(4)}`,
			`[ESTIMATE] Pinned Config A (${strongModelKey}): $${outcome.estimatedPinnedStrongCostUsd.toFixed(4)} (${savingsSign} $${Math.abs(outcome.estimatedSavingsUsd).toFixed(4)})`,
			`Trace: ${this.traceFilePath}`,
		].join("\n");
	}

	private appendJsonl(record: DecisionRecord | TaskOutcomeRecord): void {
		fs.appendFileSync(this.traceFilePath, `${JSON.stringify(record)}\n`, "utf8");
	}
}
