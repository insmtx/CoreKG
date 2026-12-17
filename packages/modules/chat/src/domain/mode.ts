import type { ChatMode } from "./session.js";

/** Modes with a working pipeline; the rest answer 501 instead of faking an answer. */
const available = new Set<ChatMode>(["forest", "forest_agent", "direct", "excel", "agent"]);

export function isModeAvailable(mode: ChatMode): boolean {
  return available.has(mode);
}
