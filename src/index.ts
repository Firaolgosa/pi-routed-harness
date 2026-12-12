import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext, ModelRoute } from "@earendil-works/pi-coding-agent";
import { loadPolicyFromFile, resolveDefaultPolicyPath } from "./policy.ts";
import { RoutedHarnessController } from "./router.ts";
import { registerRoutedSubtaskTool } from "./subtask.ts";
import { TraceRecorder } from "./trace.ts";
import type { RoutingPolicy } from "./types.ts";

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));

function extractMessageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((block: any) => (block && block.type === "text" && typeof block.text === "string" ? [block.text] : []))
		.join("\n");
}

function estimateContextTokens(ctx: ExtensionContext, fallbackText: string): number {
	const usage = ctx.getContextUsage?.();
	if (usage && typeof usage.tokens === "number" && usage.tokens > 0) {
		return usage.tokens;
	}
	return Math.max(256, Math.ceil(fallbackText.length / 4) + 8000);
}

async function applyPhysicalSelection(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	provider: string,
	modelId: string,
	effort: string,
): Promise<boolean> {
	const model = ctx.modelRegistry.find(provider, modelId);
	if (!model) return false;
	const ok = await pi.setModel(model);
	if (ok) {
		pi.setThinkingLevel(effort as any);
	}
	return ok;
}

/**
 * Pi Routed Harness Extension entrypoint.
 *
 * Credits:
 * - Virtual model routing hook pattern (`registerVirtualModel`) inspired by Pi's
 *   `packages/coding-agent/examples/extensions/jev-router.ts`.
 * - Sub-task child process invocation inspired by `packages/coding-agent/examples/extensions/subagent/index.ts`.
 * - All policy loading, sensitive-path floors, switch-cost pricing, cache tracking,
 *   compaction cache-reset handling, JSONL traces, `/route` controls, and receipt
 *   reporting are original Copperline Routed Harness modules under `plugin/src/`.
 */
export default function routedHarnessExtension(pi: ExtensionAPI): void {
	pi.registerFlag("router-engine", {
		description: "Routing decision engine to use: heuristic | hosted-llm",
		type: "string",
	});
	pi.registerFlag("router-policy", {
		description: "Path to policy.yaml file",
		type: "string",
	});
	pi.registerFlag("router-trace-dir", {
		description: "Directory where JSONL routing traces are written",
		type: "string",
	});
	pi.registerFlag("no-routing", {
		description: "Disable dynamic routing and stay pinned to Configuration A's strong model",
		type: "boolean",
		default: false,
	});

	let controller: RoutedHarnessController | null = null;
	let receiptEmittedForRun = false;
	const pendingToolArgs = new Map<string, Record<string, unknown>>();

	function ensureController(ctx: ExtensionContext): RoutedHarnessController {
		if (controller) return controller;
		const flagPolicy = pi.getFlag("router-policy");
		const policyPath =
			typeof flagPolicy === "string" && flagPolicy.length > 0
				? flagPolicy
				: resolveDefaultPolicyPath(ctx.cwd, PLUGIN_DIR);
		const policy: RoutingPolicy = loadPolicyFromFile(policyPath);

		const flagEngine = pi.getFlag("router-engine") || process.env.PI_ROUTER_ENGINE;
		const engineOverride = flagEngine === "hosted-llm" ? "hosted-llm" : flagEngine === "heuristic" ? "heuristic" : undefined;
		const routingOff = Boolean(pi.getFlag("no-routing")) || process.env.PI_ROUTED_OFF === "1";

		const flagTraceDir = pi.getFlag("router-trace-dir") || process.env.PI_ROUTER_TRACE_DIR;
		const traceDir =
			typeof flagTraceDir === "string" && flagTraceDir.length > 0
				? path.resolve(ctx.cwd, flagTraceDir)
				: path.resolve(ctx.cwd, "traces");

		const runId = process.env.PI_ROUTER_RUN_ID || `run_${Date.now()}`;
		const sessionId = ctx.sessionManager?.getSessionId?.() || `sess_${process.pid}`;
		const traceRecorder = new TraceRecorder(traceDir, runId, sessionId);

		controller = new RoutedHarnessController({
			policy,
			traceRecorder,
			engineOverride,
			routingEnabled: !routingOff,
		});
		return controller;
	}

	// Register `/route` command for engineer transparency, engine swapping, and instant kill-switch.
	pi.registerCommand("route", {
		description: "Inspect routing decisions, switch engines, or turn routing off (/route [status|off|on|engine <id>])",
		handler: async (args, ctx) => {
			const c = ensureController(ctx);
			const parts = args.trim().split(/\s+/).filter(Boolean);
			const sub = (parts[0] || "status").toLowerCase();

			if (sub === "off" || sub === "stop") {
				c.setRoutingEnabled(false);
				const strong = c.policy.models[c.policy.strongModel];
				await applyPhysicalSelection(pi, ctx, strong.provider, strong.modelId, strong.defaultEffort);
				ctx.ui.setStatus("router", `router: OFF (${strong.key})`);
				ctx.ui.notify(`Routing switched OFF. Pinned to ${strong.key} (${strong.defaultEffort}).`, "info");
				return;
			}

			if (sub === "on") {
				c.setRoutingEnabled(true);
				ctx.ui.setStatus("router", `router: ON (${c.getActiveEngineId()})`);
				ctx.ui.notify(`Routing switched ON (engine: ${c.getActiveEngineId()}).`, "info");
				return;
			}

			if (sub === "engine") {
				const target = parts[1];
				if (target !== "heuristic" && target !== "hosted-llm") {
					ctx.ui.notify("Usage: /route engine <heuristic|hosted-llm>", "warning");
					return;
				}
				c.setActiveEngine(target);
				ctx.ui.setStatus("router", `router: ON (${target})`);
				ctx.ui.notify(`Decision engine swapped to "${target}" without modifying policy v${c.policy.version}.`, "info");
				return;
			}

			const explanation = c.formatPlainExplanation(5);
			ctx.ui.notify(explanation, "info");
		},
	});

	// Register Level-2 fresh-context sub-task tool once at extension load.
	registerRoutedSubtaskTool(pi, ensureController);

	pi.on("session_start", async (_event, ctx) => {
		const c = ensureController(ctx);
		receiptEmittedForRun = false;
		ctx.ui.setStatus(
			"router",
			c.isRoutingEnabled() ? `router: ON (${c.getActiveEngineId()})` : `router: OFF (${c.policy.strongModel})`,
		);
	});

	// Virtual model mode (`--model router/auto`) runs directly inside AgentSession.prepareRequest
	// immediately before `streamAssistantResponse` so every call uses the routed model immediately.
	pi.registerVirtualModel({
		provider: "router",
		id: "auto",
		name: "Copperline Auto Router",
		thinkingLevels: ["low", "medium", "high"],
		contextWindow: 1_000_000,
		maxTokens: 65_536,
		async route(request, ctx): Promise<ModelRoute> {
			const c = ensureController(ctx);
			if (request.reason === "direct") {
				const cheap = c.policy.models[c.policy.cheapModel];
				const m = ctx.modelRegistry.find(cheap.provider, cheap.modelId) ?? ctx.modelRegistry.find(c.policy.models[c.policy.strongModel].provider, c.policy.models[c.policy.strongModel].modelId)!;
				return { model: m, thinkingLevel: cheap.defaultEffort };
			}
			const lastUser = request.messages.filter((m) => m.role === "user").at(-1);
			const userText = extractMessageText(lastUser?.content);
			const prefixTokens = estimateContextTokens(ctx, userText);
			const { decision } = await c.routeStep({
				level: "turn",
				prefixTokens,
				userPrompt: userText,
				extensionContext: ctx,
				signal: request.signal,
			});
			const physical = ctx.modelRegistry.find(decision.chosenModel.provider, decision.chosenModel.modelId);
			if (!physical) {
				throw new Error(`Routed model ${decision.chosenModel.key} is unavailable in Pi ModelRegistry`);
			}
			ctx.ui.setStatus("router", `${decision.chosenModel.key}:${decision.chosenEffort} (${decision.ruleFired})`);
			return { model: physical, thinkingLevel: decision.chosenEffort };
		},
	});

	// Physical-model mode (`--model <provider>/<id>`):
	// Turn 0 runs in `before_agent_start`; subsequent turns run in `turn_start` BEFORE `prepareRequest` snapshots config.model.
	pi.on("before_agent_start", async (event, ctx) => {
		const c = ensureController(ctx);
		receiptEmittedForRun = false;
		if (ctx.model?.provider === "router" && ctx.model?.id === "auto") return;
		const prefixTokens = estimateContextTokens(ctx, event.prompt);
		const { decision } = await c.routeStep({
			level: "turn",
			prefixTokens,
			userPrompt: event.prompt,
			extensionContext: ctx,
		});
		if (c.isRoutingEnabled()) {
			await applyPhysicalSelection(pi, ctx, decision.chosenModel.provider, decision.chosenModel.modelId, decision.chosenEffort);
		}
		ctx.ui.setStatus("router", `${decision.chosenModel.key}:${decision.chosenEffort} (${decision.ruleFired})`);
	});

	pi.on("turn_start", async (event, ctx) => {
		if (event.turnIndex === 0) return;
		const c = ensureController(ctx);
		if (ctx.model?.provider === "router" && ctx.model?.id === "auto") return;
		const prefixTokens = estimateContextTokens(ctx, c.signalState.lastUserPrompt);
		const { decision } = await c.routeStep({
			level: "turn",
			prefixTokens,
			extensionContext: ctx,
		});
		if (c.isRoutingEnabled()) {
			await applyPhysicalSelection(pi, ctx, decision.chosenModel.provider, decision.chosenModel.modelId, decision.chosenEffort);
		}
		ctx.ui.setStatus("router", `${decision.chosenModel.key}:${decision.chosenEffort} (${decision.ruleFired})`);
	});

	pi.on("tool_execution_start", (event) => {
		if (event.args && typeof event.args === "object") {
			pendingToolArgs.set(event.toolCallId, event.args as Record<string, unknown>);
		}
	});

	pi.on("tool_execution_end", (event, ctx) => {
		const c = ensureController(ctx);
		const args = pendingToolArgs.get(event.toolCallId);
		pendingToolArgs.delete(event.toolCallId);
		c.onToolEnd(event.toolName, args, event.isError);
	});

	pi.on("after_provider_response", (event, ctx) => {
		const c = ensureController(ctx);
		c.onRateLimitResponse(event.status);
	});

	pi.on("message_end", (event, ctx) => {
		const c = ensureController(ctx);
		const msg = event.message as any;
		if (!msg || msg.role !== "assistant" || !msg.usage) return;
		c.recordAssistantUsage({
			input: Number(msg.usage.input ?? 0),
			output: Number(msg.usage.output ?? 0),
			cacheRead: Number(msg.usage.cacheRead ?? 0),
			cacheWrite: Number(msg.usage.cacheWrite ?? 0),
			totalTokens: Number(msg.usage.totalTokens ?? 0),
			providerCostTotal: Number(msg.usage.cost?.total ?? 0),
			stopReason: String(msg.stopReason ?? "stop"),
		});
	});

	pi.on("turn_end", (_event, ctx) => {
		const c = ensureController(ctx);
		c.onTurnEnd();
	});

	// Treat compaction explicitly as a full prompt-cache reset for all models.
	pi.on("session_compact", (_event, ctx) => {
		const c = ensureController(ctx);
		c.onCompaction();
	});

	// IMPORTANT: Never rewrite `event.payload` in `before_provider_request` so we do not break prompt caches.

	const emitReceiptOnce = (status: "settled" | "shutdown", ctx: ExtensionContext) => {
		if (receiptEmittedForRun || !controller) return;
		receiptEmittedForRun = true;
		const outcome = controller.traceRecorder.writeOutcome(
			controller.policy,
			status,
			controller.signalState.rateLimitCount429,
		);
		const receipt = controller.traceRecorder.formatReceipt(outcome, controller.policy.strongModel);
		pi.appendEntry("routed-harness-receipt", { outcome, receipt });
		if (ctx.hasUI) {
			ctx.ui.notify(receipt, "info");
		} else {
			process.stderr.write(`${receipt}\n`);
		}
	};

	pi.on("agent_settled", (_event, ctx) => {
		emitReceiptOnce("settled", ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		emitReceiptOnce("shutdown", ctx);
	});
}
