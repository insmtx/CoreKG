import type { ChatMode } from "./session.js";

/** Modes with a working pipeline; the rest answer 501 instead of faking an answer. */
const available = new Set<ChatMode>([
  "forest",
  "forest_agent",
  "graph",
  "direct",
  "excel",
  "agent",
]);

export function isModeAvailable(mode: ChatMode): boolean {
  return available.has(mode);
}

/** Non-baseline modes require the matching namespace capability plugin. */
const modePluginKeys: Partial<Record<ChatMode, string>> = {
  forest_agent: "chat.forest_agent",
  graph: "semantic.graph",
  excel: "document.excel",
  agent: "chat.agent",
};

export function modePluginKey(mode: ChatMode): string | undefined {
  return modePluginKeys[mode];
}
