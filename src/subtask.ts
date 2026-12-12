import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { computeActualUsageCostUsd } from "./estimator.ts";
import type { RoutedHarnessController } from "./router.ts";
import type { ActualUsageReport } from "./types.ts";

/**
 * Isolated fresh-context sub-task routing tool (`routed_subtask`).
 * Subprocess `pi --mode json --no-session` execution pattern adapted from Pi's
 * `packages/coding-agent/examples/extensions/subagent/index.ts` (Mario Zechner / Pi MIT).
 *
 * Our additions:
 * - Level-2 fresh-context routing decision (`level: "subtask"`, zero parent prefix carry-over).
 * - Structured sub-task spec framing (`goal`, `target_files`, `constraints`, `acceptance_check`).
 * - Usage attribution back into parent session + JSONL decision trace.
 */
export const RoutedSubtaskParams = {
	type: "object",
	additionalProperties: false,
	properties: {
		goal: { type: "string", description: "Self-contained objective for the fresh-context child agent." },
		target_files: {
			type: "array",
			items: { type: "string" },
			description: "Files or directories the child agent should inspect or modify (used for spec & policy floor checks).",
		},
		constraints: {
			type: "array",
			items: { type: "string" },
			description: "Non-negotiable invariants or constraints the child agent must obey.",
		},
		acceptance_check: {
			type: "string",
			description: "Verification command or criteria the child must run before finishing.",
		},
	},
	required: ["goal", "target_files"],
} as unknown as TSchema;

export interface SubtaskRunResult {
	exitCode: number;
	outputText: string;
	usage: ActualUsageReport;
}

export function buildSubtaskSpecPrompt(input: {
	goal: string;
	target_files: string[];
	constraints?: string[];
	acceptance_check?: string;
}): string {
	const sections = [
		"# Delegated Sub-Task Specification",
		"",
		"## Goal",
		input.goal,
		"",
		"## Target Files & Scope",
		input.target_files.length > 0 ? input.target_files.map((f) => `- ${f}`).join("\n") : "- (unspecified)",
	];
	if (input.constraints && input.constraints.length > 0) {
		sections.push("", "## Constraints", ...input.constraints.map((c) => `- ${c}`));
	}
	if (input.acceptance_check) {
		sections.push("", "## Acceptance Check", input.acceptance_check);
	}
	sections.push("", "Work strictly from this spec and report concise findings, edits made, and check output.");
	return sections.join("\n");
}

export function registerRoutedSubtaskTool(
	pi: ExtensionAPI,
	getController: (ctx: ExtensionContext) => RoutedHarnessController,
): void {
	pi.registerTool({
		name: "routed_subtask",
		label: "Routed Sub-Task",
		description:
			"Run an isolated sub-task in a fresh Pi context window with a written spec instead of carrying parent conversation history. Automatically selects strong vs cheap model under policy governance.",
		parameters: RoutedSubtaskParams,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const controller = getController(ctx);
			const specPrompt = buildSubtaskSpecPrompt(params);
			const approxPrefixTokens = Math.ceil(specPrompt.length / 4) + 1200;

			const { decision, record } = await controller.routeStep({
				level: "subtask",
				prefixTokens: approxPrefixTokens,
				subtaskSpec: {
					goal: params.goal,
					targetFiles: params.target_files,
					constraints: params.constraints ?? [],
				},
				extensionContext: ctx,
				signal,
			});

			const startMs = Date.now();
			const childResult = await spawnIsolatedPiSubtask({
				cwd: ctx.cwd,
				provider: decision.chosenModel.provider,
				modelId: decision.chosenModel.modelId,
				thinking: decision.chosenEffort,
				prompt: specPrompt,
				signal,
			});

			const costUsd =
				childResult.usage.costUsd > 0
					? childResult.usage.costUsd
					: computeActualUsageCostUsd(decision.chosenModel, childResult.usage);
			const usageReport: ActualUsageReport = {
				...childResult.usage,
				costUsd: Number(costUsd.toFixed(6)),
				latencyMs: Date.now() - startMs,
				stopReason: childResult.exitCode === 0 ? "stop" : "error",
			};

			record.actualUsage = usageReport;
			record.estimationErrorUsd = Number((record.switchEstimate.estimatedUsd - usageReport.costUsd).toFixed(8));
			controller.traceRecorder.recordCompletedSubtask(record);
			controller.signalState.cumulativeCostUsd += usageReport.costUsd;

			if (typeof pi.appendUsage === "function") {
				try {
					pi.appendUsage({
						provider: decision.chosenModel.provider,
						model: decision.chosenModel.modelId,
						usage: {
							input: usageReport.input,
							output: usageReport.output,
							cacheRead: usageReport.cacheRead,
							cacheWrite: usageReport.cacheWrite,
							totalTokens: usageReport.totalTokens,
							cost: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								total: usageReport.costUsd,
							},
						},
					} as any);
				} catch {
					// Ignore if host runtime rejects synthetic usage entry in headless mocks.
				}
			}

			const header = `[routed_subtask -> ${decision.chosenModel.key}:${decision.chosenEffort} | rule=${decision.ruleFired} | cost=$${usageReport.costUsd.toFixed(4)}]`;
			return {
				content: [{ type: "text", text: `${header}\n\n${childResult.outputText || "(no output)"}` }],
				details: { decision: record, exitCode: childResult.exitCode },
				isError: childResult.exitCode !== 0,
			};
		},
	});
}

async function spawnIsolatedPiSubtask(params: {
	cwd: string;
	provider: string;
	modelId: string;
	thinking: string;
	prompt: string;
	signal?: AbortSignal;
}): Promise<SubtaskRunResult> {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-routed-subtask-"));
	const specPath = path.join(tmpDir, "spec.md");
	fs.writeFileSync(specPath, params.prompt, "utf8");

	const args = [
		"--mode",
		"json",
		"--no-session",
		"--no-extensions",
		"--model",
		`${params.provider}/${params.modelId}`,
		"--thinking",
		params.thinking,
		"-p",
		`@${specPath}`,
	];

	return new Promise<SubtaskRunResult>((resolve) => {
		const proc = spawn("pi", args, { cwd: params.cwd, stdio: ["ignore", "pipe", "pipe"] });
		let stdoutBuf = "";
		let stderrText = "";
		let finalAssistantText = "";
		const usage: ActualUsageReport = {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			costUsd: 0,
			latencyMs: 0,
			stopReason: "stop",
		};

		const onAbort = () => proc.kill("SIGTERM");
		params.signal?.addEventListener("abort", onAbort, { once: true });

		proc.stdout.on("data", (chunk: Buffer) => {
			stdoutBuf += chunk.toString("utf8");
			const lines = stdoutBuf.split("\n");
			stdoutBuf = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.trim()) continue;
				try {
					const evt = JSON.parse(line) as any;
					if (evt.type === "message_end" && evt.message?.role === "assistant") {
						const msg = evt.message;
						const textParts = Array.isArray(msg.content)
							? msg.content.filter((c: any) => c.type === "text").map((c: any) => String(c.text ?? ""))
							: [];
						if (textParts.length > 0) finalAssistantText = textParts.join("\n");
						if (msg.usage) {
							usage.input += Number(msg.usage.input ?? 0);
							usage.output += Number(msg.usage.output ?? 0);
							usage.cacheRead += Number(msg.usage.cacheRead ?? 0);
							usage.cacheWrite += Number(msg.usage.cacheWrite ?? 0);
							usage.totalTokens += Number(msg.usage.totalTokens ?? 0);
							usage.costUsd += Number(msg.usage.cost?.total ?? 0);
						}
					}
				} catch {
					// Non-JSON line from stdout; ignore safely.
				}
			}
		});

		proc.stderr.on("data", (chunk: Buffer) => {
			stderrText += chunk.toString("utf8");
		});

		proc.on("close", (code) => {
			params.signal?.removeEventListener("abort", onAbort);
			try {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			} catch {
				// Best-effort temp cleanup.
			}
			resolve({
				exitCode: code ?? 1,
				outputText: finalAssistantText || stderrText.trim(),
				usage,
			});
		});

		proc.on("error", (err) => {
			params.signal?.removeEventListener("abort", onAbort);
			resolve({
				exitCode: 1,
				outputText: `Failed to spawn isolated subtask pi process: ${err.message}`,
				usage,
			});
		});
	});
}
