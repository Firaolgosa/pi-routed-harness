import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { HostedLlmEngine } from "../src/engines/hosted-llm.ts";
import routedHarnessExtension from "../src/index.ts";
import { loadPolicyFromFile } from "../src/policy.ts";
import { RoutedHarnessController } from "../src/router.ts";
import { buildSubtaskSpecPrompt } from "../src/subtask.ts";
import { TraceRecorder } from "../src/trace.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const POLICY_PATH = path.join(REPO_ROOT, "policy/policy.yaml");

test("Pi 1.8.0 next-LLM-call timing: routing before prepareRequest takes effect immediately (and upstream contract check when sibling pi repo exists)", async () => {
	// Behavioral simulation of Pi 1.8.0's runLoop ordering:
	//   before_agent_start (turn 0) -> prepareRequest (snapshots agent.state.model) -> transformContext -> streamCall
	//   tool_execution_end -> turn_end -> turn_start -> prepareRequest (snapshots updated model) -> streamCall
	const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-nextcall-test-"));
	const handlers = new Map<string, Array<(event: any, ctx: any) => Promise<any> | any>>();
	let stateModel = { provider: "google", id: "gemini-3.1-pro-preview" };
	const streamedModels: string[] = [];

	const mockPi: any = {
		registerFlag() {},
		getFlag(name: string) {
			if (name === "router-policy") return POLICY_PATH;
			if (name === "router-trace-dir") return traceDir;
			return undefined;
		},
		registerCommand() {},
		registerTool() {},
		registerVirtualModel() {},
		on(event: string, fn: any) {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
		},
		async setModel(model: any) {
			stateModel = model;
			return true;
		},
		setThinkingLevel() {},
		appendEntry() {},
		appendUsage() {},
	};

	const mockCtx: any = {
		cwd: REPO_ROOT,
		hasUI: false,
		get model() {
			return stateModel;
		},
		sessionManager: { getSessionId: () => "nextcall-sess" },
		getContextUsage: () => ({ tokens: 2000 }),
		modelRegistry: {
			find(provider: string, id: string) {
				return { provider, id };
			},
		},
		ui: { setStatus() {}, notify() {} },
	};

	routedHarnessExtension(mockPi);
	const emit = async (name: string, ev: any) => {
		for (const fn of handlers.get(name) ?? []) await fn(ev, mockCtx);
	};

	// Turn 0: before_agent_start runs BEFORE prepareRequest snapshots stateModel -> cheap on call 0.
	await emit("session_start", { type: "session_start", reason: "startup" });
	await emit("before_agent_start", { type: "before_agent_start", prompt: "List README headings" });
	const call0Model = { ...stateModel };
	streamedModels.push(`${call0Model.provider}/${call0Model.id}`);
	assert.equal(streamedModels[0], "openrouter/deepseek/deepseek-chat-v3-0324");

	// Tool touches auth/ -> Turn 1 turn_start runs BEFORE prepareRequest -> strong on call 1.
	await emit("message_end", {
		type: "message_end",
		message: { role: "assistant", stopReason: "toolUse", usage: { input: 2000, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 2100 } },
	});
	await emit("tool_execution_start", { type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: { path: "auth/jwt.ts" } });
	await emit("tool_execution_end", { type: "tool_execution_end", toolCallId: "t1", toolName: "read", isError: false });
	await emit("turn_end", { type: "turn_end", turnIndex: 0 });
	await emit("turn_start", { type: "turn_start", turnIndex: 1 });
	const call1Model = { ...stateModel };
	streamedModels.push(`${call1Model.provider}/${call1Model.id}`);
	assert.equal(streamedModels[1], "google/gemini-3.1-pro-preview");

	// Optional sibling upstream source check when ../pi exists locally.
	const siblingLoopPath = path.resolve(REPO_ROOT, "../pi/packages/agent/src/agent-loop.ts");
	const siblingSessionPath = path.resolve(REPO_ROOT, "../pi/packages/coding-agent/src/core/agent-session.ts");
	if (fs.existsSync(siblingLoopPath) && fs.existsSync(siblingSessionPath)) {
		const agentLoopSrc = fs.readFileSync(siblingLoopPath, "utf8");
		const sessionSrc = fs.readFileSync(siblingSessionPath, "utf8");
		const turnStartIdx = agentLoopSrc.indexOf('emit({ type: "turn_start" })');
		const prepareReqIdx = agentLoopSrc.indexOf("config.prepareRequest?.(");
		const streamIdx = agentLoopSrc.indexOf("streamAssistantResponse(currentContext, config");
		assert.ok(turnStartIdx > 0 && prepareReqIdx > turnStartIdx && streamIdx > prepareReqIdx);
		const streamBody = agentLoopSrc.slice(agentLoopSrc.indexOf("async function streamAssistantResponse("));
		assert.ok(streamBody.indexOf("config.transformContext(") < streamBody.indexOf("streamFunction(config.model"));
		assert.ok(sessionSrc.includes("const model = previous?.model ?? this.agent.state.model;"));
	}

	fs.rmSync(traceDir, { recursive: true, force: true });
});

test("hosted-llm handles Google AI Studio JSON and records fallbackUsed=true on 429 rate limit", async () => {
	const policy = loadPolicyFromFile(POLICY_PATH);
	const prevOr = process.env.OPENROUTER_API_KEY;
	const prevGem = process.env.GEMINI_API_KEY;
	delete process.env.OPENROUTER_API_KEY;
	process.env.GEMINI_API_KEY = "AIza-test-dummy";

	try {
		const okEngine = new HostedLlmEngine(async () => ({
			ok: true,
			status: 200,
			async json() {
				return {
					candidates: [
						{
							content: {
								parts: [
									{
										text: JSON.stringify({
											tier: "strong",
											effort: "high",
											confidence: 0.91,
											reason: "multi-file concurrency failure",
										}),
									},
								],
							},
						},
					],
				};
			},
		}));

		const signals: any = {
			turnIndex: 1,
			level: "turn",
			prefixTokens: 12000,
			lastUserPrompt: "Fix deadlock in queue worker",
			touchedFiles: ["src/worker.ts"],
			sensitivePathHit: null,
			consecutiveToolErrors: 0,
			failedTestCommands: 1,
			consecutivePassingChecks: 0,
			turnsSinceLastError: 0,
			repeatedSameRegionEdits: 0,
			turnsWithoutProgress: 0,
			compactedSinceLastTurn: false,
			cumulativeCostUsd: 0.02,
			lastLatencyMs: 500,
			rateLimitCount429: 0,
		};

		const okRes = await okEngine.suggest(signals, { policy });
		assert.equal(okRes.suggestedTier, "strong");
		assert.equal(okRes.fallbackUsed, false);
		assert.match(okRes.rawModel ?? "", /^google\//);

		const err429Engine = new HostedLlmEngine(async () => ({
			ok: false,
			status: 429,
			async json() {
				return {};
			},
		}));
		const fbRes = await err429Engine.suggest(signals, { policy });
		assert.equal(fbRes.fallbackUsed, true);
		assert.match(fbRes.reason, /google_http_429/);
	} finally {
		if (prevOr === undefined) delete process.env.OPENROUTER_API_KEY;
		else process.env.OPENROUTER_API_KEY = prevOr;
		if (prevGem === undefined) delete process.env.GEMINI_API_KEY;
		else process.env.GEMINI_API_KEY = prevGem;
	}
});

test("repeated same-region edits and stagnant turns trigger step-up, and budget ceiling triggers hard stop", async () => {
	const policy = loadPolicyFromFile(POLICY_PATH);
	const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-stepup-test-"));
	try {
		const trace = new TraceRecorder(traceDir, "run-region", "sess-region");
		const controller = new RoutedHarnessController({ policy, traceRecorder: trace, engineOverride: "heuristic" });

		const t0 = await controller.routeStep({ level: "turn", prefixTokens: 1500, userPrompt: "Read file" });
		assert.equal(t0.decision.chosenModel.tier, "cheap");

		controller.onToolEnd("edit", { path: "src/parser.ts", startLine: 15 }, false);
		controller.onToolEnd("edit", { path: "src/parser.ts", startLine: 22 }, false);
		controller.onTurnEnd();

		const t1 = await controller.routeStep({ level: "turn", prefixTokens: 3000 });
		assert.equal(t1.decision.ruleFired, "step_up.run_signal");
		assert.equal(t1.decision.chosenModel.tier, "strong");

		controller.signalState.editRegionCounts.clear();
		controller.signalState.cumulativeCostUsd = policy.costCeilingUsdPerTask * 0.95;
		const t2 = await controller.routeStep({ level: "turn", prefixTokens: 5000 });
		assert.equal(t2.decision.ruleFired, "ceiling.budget_hard_stop");
		assert.equal(t2.decision.chosenModel.tier, "cheap");
	} finally {
		fs.rmSync(traceDir, { recursive: true, force: true });
	}
});

test("router/auto virtual model routes direct calls to cheap and sensitive turns to strong", async () => {
	const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-vm-test-"));
	let registeredVm: any;
	const mockPi: any = {
		registerFlag() {},
		getFlag(name: string) {
			if (name === "router-policy") return POLICY_PATH;
			if (name === "router-trace-dir") return traceDir;
			return undefined;
		},
		registerCommand() {},
		registerTool() {},
		registerVirtualModel(vm: any) {
			registeredVm = vm;
		},
		on() {},
		async setModel() {
			return true;
		},
		setThinkingLevel() {},
		appendEntry() {},
	};

	routedHarnessExtension(mockPi);
	assert.ok(registeredVm);

	const mockCtx: any = {
		cwd: REPO_ROOT,
		hasUI: false,
		getContextUsage: () => ({ tokens: 2000 }),
		modelRegistry: {
			find(provider: string, id: string) {
				return { provider, id };
			},
		},
		ui: { setStatus() {}, notify() {} },
	};

	const directRoute = await registeredVm.route({ reason: "direct", messages: [], thinkingLevel: "medium" }, mockCtx);
	assert.equal(directRoute.model.provider, "openrouter");

	const authRoute = await registeredVm.route(
		{
			reason: "user",
			messages: [{ role: "user", content: "Fix token check in auth/session.ts, use cheapest model" }],
			thinkingLevel: "low",
		},
		mockCtx,
	);
	assert.equal(authRoute.model.provider, "google");
	assert.equal(authRoute.thinkingLevel, "medium");

	const specPrompt = buildSubtaskSpecPrompt({
		goal: "Verify parser handles quotes",
		target_files: ["src/parser.ts"],
		constraints: ["Do not modify public API"],
		acceptance_check: "npm test",
	});
	assert.match(specPrompt, /## Goal/);
	assert.match(specPrompt, /## Acceptance Check/);

	fs.rmSync(traceDir, { recursive: true, force: true });
});
