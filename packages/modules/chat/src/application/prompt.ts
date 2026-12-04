/** Grounding instructions; the `[n]` markers map to the context items in order. */
export function buildSystemPrompt(context: string): string {
  if (context === "") {
    return "你是知识库助手。没有检索到资料时如实说明，不要编造。";
  }
  return [
    "你是知识库助手。只依据下面的资料回答，",
    "引用时在句末用 [n] 标注对应资料编号；资料不足就说不知道。",
    "",
    context,
  ].join("\n");
}
