import crypto from 'node:crypto';

export function stableHash(input: string, length = 8): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, length);
}

export function slugify(input: string, maxLength = 48): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return slug || 'item';
}

export function testSlug(titlePath: string[]): string {
  const joined = titlePath.filter(Boolean).join(' ');
  const key = joined || 'test';
  return `${slugify(key, 40)}-${stableHash(key)}`;
}

export function shorthandFingerprint(prefix: string, parts: string[]): string {
  return `${prefix}:${stableHash(parts.join('|'), 12)}`;
}
