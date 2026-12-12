/**
 * Offline turn-0 routing dry run on the held-out tasks. NOT a Best run.
 *
 * Feeds each held-out task's real issue text (Harbor's cached instruction.md) through the
 * plugin's real RoutedHarnessController with the heuristic engine, exactly as the plugin's
 * `before_agent_start` handler does on turn 0, and writes the resulting decision record to
 * traces/offline-turn0/. No LLM is called: the heuristic engine is local code. The prefix
 * estimate is the plugin's own fallback (promptChars / 4 + 8000), since there is no live
 * Pi session to report context usage. Later turns depend on tool results and model output,
 * so they cannot be produced offline.
 *
 * Usage: node --experimental-strip-types scripts/routed/offline_turn0.ts [HELDOUT.md] [harbor task cache dir]
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadPolicyFromFile } from "../../src/policy.ts";
import { RoutedHarnessController } from "../../src/router.ts";
import { TraceRecorder } from "../../src/trace.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const heldoutPath = path.resolve(process.argv[2] ?? path.join(REPO_ROOT, "HELDOUT.md"));
const cacheDir = path.resolve(process.argv[3] ?? path.join(os.homedir(), ".cache/harbor/tasks/packages/swe-rebench"));
const outDir = path.join(REPO_ROOT, "traces/offline-turn0");

const ids = fs
	.readFileSync(heldoutPath, "utf8")
	.split("\n")
	.map((l) => l.split(":")[0].trim())
	.filter((l) => l && !l.startsWith("#"));

const policy = loadPolicyFromFile(path.join(REPO_ROOT, "policy/policy.yaml"));
fs.mkdirSync(outDir, { recursive: true });

for (const id of ids) {
	const taskDir = path.join(cacheDir, id);
	const versions = fs.existsSync(taskDir) ? fs.readdirSync(taskDir) : [];
	const instructionPath = versions.map((v) => path.join(taskDir, v, "instruction.md")).find((p) => fs.existsSync(p));
	if (!instructionPath) {
		console.log(`${id}: no cached instruction.md under ${taskDir}; skipped`);
		continue;
	}
	const prompt = fs.readFileSync(instructionPath, "utf8");
	const outFile = path.join(outDir, `offline-turn0_${id}.jsonl`);
	fs.rmSync(outFile, { force: true });

	const trace = new TraceRecorder(outDir, "offline-turn0", id);
	const controller = new RoutedHarnessController({ policy, traceRecorder: trace, engineOverride: "heuristic" });
	const prefixTokens = Math.max(256, Math.ceil(prompt.length / 4) + 8000);
	const { decision } = await controller.routeStep({ level: "turn", prefixTokens, userPrompt: prompt });
	trace.flushPending();

	console.log(
		`${id}: ${decision.chosenModel.key}:${decision.chosenEffort} rule=${decision.ruleFired} prefix~${prefixTokens} tokens -> ${path.relative(REPO_ROOT, trace.traceFilePath)}`,
	);
}
