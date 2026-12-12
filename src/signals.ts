import { matchSensitivePath } from "./policy.ts";
import type { RoutingLevel, SessionSignals } from "./types.ts";

const TEST_COMMAND_PATTERN = /\b(pytest|vitest|jest|npm\s+test|pnpm\s+test|node\s+--test|cargo\s+test|go\s+test|unittest)\b/i;
const PATH_TOKEN_PATTERN = /(?:^|[\s"'`(])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]*)/g;

export interface SignalTrackerState {
	turnIndex: number;
	lastUserPrompt: string;
	touchedFiles: Set<string>;
	editRegionCounts: Map<string, number>;
	consecutiveToolErrors: number;
	failedTestCommands: number;
	consecutivePassingChecks: number;
	turnsSinceLastError: number;
	turnsWithoutProgress: number;
	turnMadeEditOrPass: boolean;
	compactedSinceLastTurn: boolean;
	cumulativeCostUsd: number;
	lastLatencyMs: number | null;
	rateLimitCount429: number;
}

export function createSignalTrackerState(): SignalTrackerState {
	return {
		turnIndex: 0,
		lastUserPrompt: "",
		touchedFiles: new Set(),
		editRegionCounts: new Map(),
		consecutiveToolErrors: 0,
		failedTestCommands: 0,
		consecutivePassingChecks: 0,
		turnsSinceLastError: 99,
		turnsWithoutProgress: 0,
		turnMadeEditOrPass: false,
		compactedSinceLastTurn: false,
		cumulativeCostUsd: 0,
		lastLatencyMs: null,
		rateLimitCount429: 0,
	};
}

export function extractPathTokens(text: string): string[] {
	const matches: string[] = [];
	for (const match of text.matchAll(PATH_TOKEN_PATTERN)) {
		if (match[1]) matches.push(match[1]);
	}
	return matches;
}

export function recordToolSignal(
	state: SignalTrackerState,
	toolName: string,
	args: Record<string, unknown> | undefined,
	isError: boolean,
): void {
	const filePath =
		typeof args?.path === "string"
			? args.path
			: typeof args?.file_path === "string"
				? args.file_path
				: undefined;
	if (filePath) {
		state.touchedFiles.add(filePath);
	}

	const commandText = typeof args?.command === "string" ? args.command : "";
	if (commandText) {
		for (const p of extractPathTokens(commandText)) {
			state.touchedFiles.add(p);
		}
	}

	if (isError) {
		state.consecutiveToolErrors++;
		state.turnsSinceLastError = 0;
		state.consecutivePassingChecks = 0;
		if (toolName === "bash" && TEST_COMMAND_PATTERN.test(commandText)) {
			state.failedTestCommands++;
		}
		return;
	}

	state.consecutiveToolErrors = 0;
	if (toolName === "bash" && TEST_COMMAND_PATTERN.test(commandText)) {
		state.failedTestCommands = 0;
		state.consecutivePassingChecks++;
		state.turnMadeEditOrPass = true;
	}

	if ((toolName === "edit" || toolName === "write") && filePath) {
		state.turnMadeEditOrPass = true;
		// Bucket edits by file and approximate line/offset region so repeated edits to one spot trigger step-up.
		const startLine = typeof args?.startLine === "number" ? args.startLine : typeof args?.line === "number" ? args.line : 0;
		const bucket = Math.floor(startLine / 40);
		const key = `${filePath}#${bucket}`;
		state.editRegionCounts.set(key, (state.editRegionCounts.get(key) ?? 0) + 1);
	}
}

export function onTurnCompleted(state: SignalTrackerState): void {
	if (state.turnMadeEditOrPass) {
		state.turnsWithoutProgress = 0;
	} else {
		state.turnsWithoutProgress++;
	}
	if (state.consecutiveToolErrors === 0) {
		state.turnsSinceLastError++;
	}
	state.turnMadeEditOrPass = false;
	state.compactedSinceLastTurn = false;
	state.turnIndex++;
}

export function buildSessionSignals(params: {
	state: SignalTrackerState;
	sensitivePrefixes: readonly string[];
	prefixTokens: number;
	level: RoutingLevel;
	subtaskSpec?: SessionSignals["subtaskSpec"];
}): SessionSignals {
	const { state, sensitivePrefixes, prefixTokens, level, subtaskSpec } = params;
	const candidatePaths = [
		...state.touchedFiles,
		...extractPathTokens(state.lastUserPrompt),
		...(subtaskSpec?.targetFiles ?? []),
		...(subtaskSpec ? extractPathTokens(subtaskSpec.goal) : []),
	];
	const sensitivePathHit = matchSensitivePath(candidatePaths, sensitivePrefixes);

	let maxRepeatedRegion = 0;
	for (const count of state.editRegionCounts.values()) {
		if (count > maxRepeatedRegion) maxRepeatedRegion = count;
	}

	return {
		turnIndex: state.turnIndex,
		level,
		prefixTokens,
		lastUserPrompt: state.lastUserPrompt,
		touchedFiles: Array.from(state.touchedFiles),
		sensitivePathHit,
		consecutiveToolErrors: state.consecutiveToolErrors,
		failedTestCommands: state.failedTestCommands,
		consecutivePassingChecks: state.consecutivePassingChecks,
		turnsSinceLastError: state.turnsSinceLastError,
		repeatedSameRegionEdits: maxRepeatedRegion,
		turnsWithoutProgress: state.turnsWithoutProgress,
		compactedSinceLastTurn: state.compactedSinceLastTurn,
		cumulativeCostUsd: state.cumulativeCostUsd,
		lastLatencyMs: state.lastLatencyMs,
		rateLimitCount429: state.rateLimitCount429,
		...(subtaskSpec ? { subtaskSpec } : {}),
	};
}
