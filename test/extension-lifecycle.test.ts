import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import routedHarnessExtension from "../src/index.ts";
import { loadPolicyFromFile } from "../src/policy.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const POLICY_PATH = path.join(REPO_ROOT, "policy/policy.yaml");

test("routedHarnessExtension hooks turn lifecycle, /route commands, and receipt emission without mutating payloads", async () => {
	const policy = loadPolicyFromFile(POLICY_PATH);
	const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-test-"));

	const handlers = new Map<string, Array<(event: any, ctx: any) => Promise<any> | any>>();
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<any> | any }>();
	const flags = new Map<string, unknown>([
		["router-policy", POLICY_PATH],
		["router-trace-dir", traceDir],
		["router-engine", "heuristic"],
		["no-routing", false],
	]);
	const registeredTools: string[] = [];
	const virtualModels: string[] = [];
	const appendedEntries: Array<{ type: string; data: any }> = [];
	const notifications: string[] = [];
	const statuses: string[] = [];

	let activeModel: any = { provider: "google", id: "gemini-3.1-pro-preview" };
	let activeThinking = "medium";
	const setModelCalls: Array<{ provider: string; id: string }> = [];

	const mockPi: any = {
		registerFlag(name: string, opts: any) {
			if (!flags.has(name) && opts?.default !== undefined) flags.set(name, opts.default);
		},
		getFlag(name: string) {
			return flags.get(name);
		},
		registerCommand(name: string, opts: any) {
			commands.set(name, opts);
		},
		registerTool(tool: any) {
			registeredTools.push(tool.name);
		},
		registerVirtualModel(vm: any) {
			virtualModels.push(`${vm.provider}/${vm.id}`);
		},
		on(event: string, fn: any) {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
		},
		async setModel(model: any) {
			activeModel = model;
			setModelCalls.push({ provider: model.provider, id: model.id });
			return true;
		},
		setThinkingLevel(level: string) {
			activeThinking = level;
		},
		appendEntry(type: string, data: any) {
			appendedEntries.push({ type, data });
		},
		appendUsage() {},
	};

	const mockCtx: any = {
		cwd: REPO_ROOT,
		hasUI: true,
		model: activeModel,
		sessionManager: {
			getSessionId: () => "test-session-lifecycle",
		},
		getContextUsage: () => ({ tokens: 2500 }),
		modelRegistry: {
			find(provider: string, id: string) {
				return { provider, id };
			},
		},
		ui: {
			setStatus(_k: string, text: string) {
				statuses.push(text);
			},
			notify(text: string) {
				notifications.push(text);
			},
		},
	};

	routedHarnessExtension(mockPi);

	assert.ok(registeredTools.includes("routed_subtask"));
	assert.ok(virtualModels.includes("router/auto"));
	assert.ok(commands.has("route"));

	const emit = async (name: string, event: any) => {
		for (const fn of handlers.get(name) ?? []) {
			await fn(event, mockCtx);
		}
	};

	await emit("session_start", { type: "session_start", reason: "startup" });
	await emit("before_agent_start", { type: "before_agent_start", prompt: "Inspect README.md" });

	// Opening low-complexity turn switches to cheap model via pi.setModel before call 0.
	assert.equal(activeModel.provider, "openrouter");
	assert.equal(activeThinking, "low");

	await emit("message_end", {
		type: "message_end",
		message: {
			role: "assistant",
			stopReason: "toolUse",
			usage: { input: 2500, output: 120, cacheRead: 0, cacheWrite: 0, totalTokens: 2620 },
		},
	});
	await emit("tool_execution_start", {
		type: "tool_execution_start",
		toolCallId: "tc-1",
		toolName: "edit",
		args: { path: "payments/ledger.ts", startLine: 10 },
	});
	await emit("tool_execution_end", {
		type: "tool_execution_end",
		toolCallId: "tc-1",
		toolName: "edit",
		isError: false,
	});
	await emit("turn_end", { type: "turn_end", turnIndex: 0 });

	// Turn 1 touches payments/ -> sensitive-path floor steps up immediately to strong model.
	await emit("turn_start", { type: "turn_start", turnIndex: 1 });
	assert.equal(activeModel.provider, "google");
	assert.equal(activeModel.id, "gemini-3.1-pro-preview");
	assert.equal(setModelCalls.length, 2);

	// Test `/route status`, `/route engine hosted-llm`, and `/route off`.
	const routeCmd = commands.get("route")!;
	await routeCmd.handler("status", mockCtx);
	assert.match(notifications.at(-1)!, /Latest decisions:/);

	await routeCmd.handler("engine hosted-llm", mockCtx);
	assert.match(notifications.at(-1)!, /hosted-llm/);

	await routeCmd.handler("off", mockCtx);
	assert.match(notifications.at(-1)!, /Routing switched OFF/);
	assert.equal(activeModel.provider, "google");

	await emit("agent_settled", { type: "agent_settled" });
	assert.equal(appendedEntries.length, 1);
	assert.equal(appendedEntries[0].type, "routed-harness-receipt");
	assert.match(notifications.at(-1)!, /\[ESTIMATE\] Pinned Config A/);

	const traceFiles = fs.readdirSync(traceDir).filter((f) => f.endsWith(".jsonl"));
	assert.equal(traceFiles.length, 1);

	fs.rmSync(traceDir, { recursive: true, force: true });
});
