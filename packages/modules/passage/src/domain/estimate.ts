/**
 * Rough token estimate: CJK characters are close to one token each, Latin text
 * is under 2 characters per token. A 512-token budget therefore stays far
 * below the 8192 embedding limit even when the estimate is off by ~2x.
 *
 * shortcut: character-based estimate, switch to a tokenizer when an upstream
 * embedding provider rejects chunks on length.
 */
export function estimateTokens(text: string): number {
  if (text === "") {
    return 0;
  }
  return Math.max(1, Math.ceil(Array.from(text).length / 2));
}
