import { useMemo, type CSSProperties, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { color, fontSize, radius, space } from '../design/tokens'
import { CitationChip } from './CitationChip'
import type { ChatReferenceItem } from './chat-reference'

export interface MarkdownContentProps {
  content: string
  streaming?: boolean
  references?: readonly ChatReferenceItem[]
  namespaceId?: string
}

const cellStyle: CSSProperties = {
  border: `1px solid ${color.border}`,
  padding: '6px 8px',
  textAlign: 'left',
  verticalAlign: 'top',
}

const baseComponents: Components = {
  h1: ({ children }) => (
    <h4 style={{ margin: `${space.sm}px 0 ${space.xs}px`, fontSize: fontSize.section }}>
      {children}
    </h4>
  ),
  h2: ({ children }) => (
    <h5 style={{ margin: `${space.sm}px 0 ${space.xs}px`, fontSize: fontSize.body }}>
      {children}
    </h5>
  ),
  h3: ({ children }) => (
    <h6 style={{ margin: `${space.sm}px 0 ${space.xs}px`, fontSize: fontSize.body }}>
      {children}
    </h6>
  ),
  p: ({ children }) => <p style={{ margin: `0 0 ${space.sm}px` }}>{children}</p>,
  ul: ({ children }) => (
    <ul style={{ margin: `0 0 ${space.sm}px`, paddingLeft: 20 }}>{children}</ul>
  ),
  ol: ({ children }) => (
    <ol style={{ margin: `0 0 ${space.sm}px`, paddingLeft: 20 }}>{children}</ol>
  ),
  li: ({ children }) => <li style={{ marginBottom: 2 }}>{children}</li>,
  table: ({ children }) => (
    <div style={{ margin: `${space.sm}px 0`, overflowX: 'auto' }}>
      <table
        style={{
          borderCollapse: 'collapse',
          width: '100%',
          fontSize: fontSize.small,
          lineHeight: 1.65,
        }}
      >
        {children}
      </table>
    </div>
  ),
  th: ({ children }) => (
    <th style={{ ...cellStyle, background: color.primaryBg, fontWeight: 600 }}>
      {children}
    </th>
  ),
  td: ({ children }) => <td style={cellStyle}>{children}</td>,
  code: ({ children }) => (
    <code
      style={{
        padding: '1px 4px',
        borderRadius: radius.control,
        background: color.primaryBg,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        fontSize: fontSize.small,
      }}
    >
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre
      style={{
        margin: `${space.sm}px 0`,
        padding: space.sm,
        borderRadius: radius.control,
        background: color.bgPage,
        overflowX: 'auto',
        fontSize: fontSize.small,
        lineHeight: 1.6,
      }}
    >
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote
      style={{
        margin: `${space.sm}px 0`,
        paddingLeft: space.sm,
        borderLeft: `3px solid ${color.primary}`,
        color: color.textSecondary,
      }}
    >
      {children}
    </blockquote>
  ),
  hr: () => <hr style={{ border: 0, borderTop: `1px solid ${color.border}`, margin: space.sm }} />,
}

/**
 * Turns valid `[n]` citation markers into internal links so the renderer can
 * show source popovers. Fenced blocks, inline code and out-of-range numbers
 * such as `[2024]` stay untouched.
 */
export function linkCitationMarkers(markdown: string, referenceCount = 0): string {
  if (referenceCount <= 0) return markdown;
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]+`)/g)
    .map((segment, index) =>
      index % 2 === 1
        ? segment
        : segment.replace(/\[(\d+)\](?!\()/g, (match, number: string) => {
            const value = Number(number);
            return value >= 1 && value <= referenceCount
              ? `[[${number}]](#cite-${number})`
              : match;
          }),
    )
    .join("");
}

/** Renders assistant Markdown (GFM tables, lists, code) inside V3 pages. */
export function MarkdownContent({
  content,
  streaming = false,
  references,
  namespaceId,
}: MarkdownContentProps): ReactNode {
  const rendered = useMemo(
    () => linkCitationMarkers(content, references?.length ?? 0),
    [content, references],
  );
  const components = useMemo<Components>(
    () => ({
      ...baseComponents,
      a: ({ children, href }) => {
        if (typeof href === "string" && href.startsWith("#cite-")) {
          const index = Number(href.slice("#cite-".length));
          if (Number.isInteger(index) && index > 0) {
            return (
              <CitationChip
                index={index}
                reference={references?.[index - 1]}
                namespaceId={namespaceId ?? ""}
              />
            );
          }
        }
        return (
          <a href={href} target="_blank" rel="noreferrer" style={{ color: color.primary }}>
            {children}
          </a>
        );
      },
    }),
    [namespaceId, references],
  );
  if (content.trim() === '') return null
  return (
    <div
      className="v3-markdown"
      style={{
        color: color.textPrimary,
        fontSize: fontSize.body,
        lineHeight: 1.75,
        wordBreak: 'break-word',
      }}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {rendered}
      </ReactMarkdown>
      {streaming && (
        <span
          aria-hidden
          style={{
            display: 'inline-block',
            width: 7,
            height: 16,
            marginLeft: 2,
            verticalAlign: 'text-bottom',
            background: color.primary,
            animation: 'v3-blink 1s steps(2, start) infinite',
          }}
        />
      )}
    </div>
  )
}
