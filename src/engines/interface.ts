import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { EngineSuggestion, RoutingPolicy, SessionSignals } from "../types.ts";

export interface EngineContext {
	policy: RoutingPolicy;
	extensionContext?: ExtensionContext;
	signal?: AbortSignal;
}

/**
 * Shared interface implemented by every swappable decision engine.
 * Engines return advisory suggestions only; policy rules enforce floors, ceilings, and cache guards afterwards.
 */
export interface DecisionEngine {
	readonly id: "heuristic" | "hosted-llm";
	suggest(signals: SessionSignals, ctx: EngineContext): Promise<EngineSuggestion>;
}
