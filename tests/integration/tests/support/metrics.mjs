import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = join(ROOT, "..", "..", ".artifacts");

/** Lowercases and removes whitespace/punctuation so Chinese facts compare reliably. */
export function normalize(value) {
  return String(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。！？、；：""''（）()\[\]{}<>《》.,!?;:'"`~@#$%^&*_+=|\\/-]/g, "");
}

export function containsFact(text, fact) {
  return normalize(text).includes(normalize(fact));
}

/** Fraction of markers found in the first k contents. */
export function recallAtK(markers, contents, k = 5) {
  if (markers.length === 0) return 1;
  const top = contents.slice(0, k).map(normalize);
  const hits = markers.filter((marker) => top.some((text) => text.includes(normalize(marker))));
  return hits.length / markers.length;
}

/** Mean reciprocal rank of the first content containing each marker. */
export function mrr(markers, contents) {
  if (markers.length === 0) return 1;
  const values = markers.map((marker) => {
    const index = contents.findIndex((text) => normalize(text).includes(normalize(marker)));
    return index === -1 ? 0 : 1 / (index + 1);
  });
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function citationHit(references, documentPublicId) {
  return references.some((reference) => reference.document_public_id === documentPublicId);
}

export function average(values) {
  const usable = values.filter((value) => typeof value === "number" && Number.isFinite(value));
  return usable.length === 0 ? null : usable.reduce((sum, value) => sum + value, 0) / usable.length;
}

/** Asks the judge model for a 1-5 score. Returns null instead of failing a suite. */
export async function judgeAnswer({ baseUrl, apiKey, model, question, answer, reference, timeoutMs = 60_000 }) {
  if (baseUrl === "" || model === "") return null;
  const prompt = [
    "你是知识库问答的评审。按事实正确、引用支持、无编造三项，给回答打 1-5 分。",
    "只输出一个数字，不要解释。",
    `问题：${question}`,
    `参考答案：${reference}`,
    `回答：${answer}`,
  ].join("\n");
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
        max_tokens: 8,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body = await response.json();
    const text = body.choices?.[0]?.message?.content ?? "";
    const match = String(text).match(/[1-5]/);
    return match === null ? null : Number(match[0]);
  } catch {
    return null;
  }
}

export function writeReport(runId, report) {
  const dir = join(ARTIFACTS, runId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "effect-report.json");
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}
