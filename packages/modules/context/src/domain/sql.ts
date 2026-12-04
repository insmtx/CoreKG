/**
 * Pulls one SELECT/WITH out of a model reply. The repository still applies the
 * keyword/table guard, so this only removes fences and obvious chatter.
 */
export function extractSelect(text: string): string | undefined {
  let value = text.trim();
  const fenced = /^```(?:sql)?\s*([\s\S]*?)```$/i.exec(value);
  if (fenced?.[1] !== undefined) {
    value = fenced[1].trim();
  }
  value = value.replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(value)) {
    return undefined;
  }
  if (value.includes(";")) {
    return undefined;
  }
  return value;
}
