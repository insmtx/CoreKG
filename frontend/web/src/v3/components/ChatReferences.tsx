import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Button, Space, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { color, fontSize, radius, space } from '../design/tokens'
import {
  chatReferencePath,
  qaReferencePath,
  referenceHeadingTail,
  shortReferenceId,
  type ChatReferenceItem,
} from './chat-reference'

type Reference = ChatReferenceItem

export interface ChatReferencesProps {
  namespaceId: string
  references: readonly Reference[]
}

function CompactReference({
  namespaceId,
  reference,
}: {
  namespaceId: string
  reference: Reference
}): ReactNode {
  const { t } = useTranslation('pages')
  const docId = reference.kind === 'passage' ? (reference.document_public_id ?? '') : ''
  const isQa = reference.kind === 'qa'
  const qaPath = reference.kind === 'qa' ? qaReferencePath(namespaceId, reference) : undefined
  const tail = referenceHeadingTail(reference)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Space size="small" wrap>
        {isQa ? (
          <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
            {t('v3.namespace.pages.search.qaReference')}
          </Tag>
        ) : reference.kind === 'passage' && docId !== '' ? (
          <Link to={chatReferencePath(namespaceId, reference)}>
            {t('v3.namespace.pages.search.documentReference', { id: shortReferenceId(docId) })}
          </Link>
        ) : (
          <Tag style={{ marginInlineEnd: 0 }}>{reference.type}</Tag>
        )}
        {qaPath !== undefined && (
          <Link to={qaPath}>{t('v3.namespace.pages.search.locateSource')}</Link>
        )}
        {reference.page !== null && (
          <Typography.Text type="secondary" style={{ fontSize: fontSize.small }}>
            {t('v3.namespace.pages.search.pageSingle', { page: reference.page })}
          </Typography.Text>
        )}
        {tail !== '' && (
          <Typography.Text type="secondary" style={{ fontSize: fontSize.small }}>
            {tail}
          </Typography.Text>
        )}
      </Space>
      {typeof reference.quote === 'string' && reference.quote !== '' && (
        <Typography.Paragraph
          type="secondary"
          ellipsis={{ rows: 1 }}
          style={{ margin: 0, fontSize: fontSize.small }}
        >
          {reference.quote}
        </Typography.Paragraph>
      )}
    </div>
  )
}

/**
 * Compact citation list: shows a few references first and expands into
 * per-document groups, so long RAG answers do not dump dozens of quotes.
 */
export function ChatReferences({ namespaceId, references }: ChatReferencesProps): ReactNode {
  const { t } = useTranslation('pages')
  const [expanded, setExpanded] = useState(false)
  const valid = references.filter((reference) => reference.ref_public_id !== '')
  const unique = valid.filter(
    (reference, index) =>
      valid.findIndex((candidate) => candidate.ref_public_id === reference.ref_public_id) ===
      index,
  )
  if (unique.length === 0) return null

  const groups = new Map<string, Reference[]>()
  for (const reference of unique) {
    const key =
      reference.kind === 'qa'
        ? `qa:${reference.ref_public_id}`
        : reference.kind === 'passage'
          ? (reference.document_public_id ?? '') === ''
            ? `ref:${reference.ref_public_id}`
            : (reference.document_public_id ?? '')
          : `ref:${reference.ref_public_id}`
    const items = groups.get(key)
    if (items === undefined) groups.set(key, [reference])
    else items.push(reference)
  }
  const compactLimit = 4
  const canExpand = unique.length > compactLimit

  return (
    <div
      data-testid="chat-references"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: space.xs,
        padding: space.sm,
        border: `1px solid ${color.border}`,
        borderRadius: radius.card,
        background: color.bgSurface,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space.sm,
          flexWrap: 'wrap',
        }}
      >
        <Space size="small" wrap>
          <Typography.Text strong>
            {t('v3.namespace.pages.search.references')}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: fontSize.small }}>
            {t('v3.namespace.pages.search.referencesSummary', {
              count: unique.length,
              docs: groups.size,
            })}
          </Typography.Text>
        </Space>
        {canExpand && (
          <Button type="link" size="small" onClick={() => setExpanded((value) => !value)}>
            {expanded
              ? t('v3.namespace.pages.search.collapseReferences')
              : t('v3.namespace.pages.search.expandReferences', { count: unique.length })}
          </Button>
        )}
      </div>
      {!expanded ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}>
          {unique.slice(0, compactLimit).map((reference) => (
            <CompactReference
              key={reference.ref_public_id}
              namespaceId={namespaceId}
              reference={reference}
            />
          ))}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
          {[...groups.entries()].map(([groupKey, items]) => (
            <div
              key={groupKey}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: space.xs,
                padding: space.sm,
                border: `1px solid ${color.border}`,
                borderRadius: radius.control,
                background: color.bgPage,
              }}
            >
              <Space size="small" wrap>
                {items[0]!.kind === 'qa' ? (
                  <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                    {t('v3.namespace.pages.search.qaReference')}
                  </Tag>
                ) : items[0]!.kind === 'passage' && (items[0]!.document_public_id ?? '') !== '' ? (
                  <Link to={chatReferencePath(namespaceId, items[0]!)}>
                    {t('v3.namespace.pages.search.documentReference', {
                      id: shortReferenceId(items[0]!.document_public_id ?? ''),
                    })}
                  </Link>
                ) : (
                  <Tag style={{ marginInlineEnd: 0 }}>{items[0]!.type}</Tag>
                )}
                <Tag style={{ marginInlineEnd: 0 }}>
                  {t('v3.namespace.pages.search.referenceDocCount', { count: items.length })}
                </Tag>
              </Space>
              {items.map((reference) => {
                const sourcePath =
                  reference.kind === 'passage' && (reference.document_public_id ?? '') !== ''
                    ? chatReferencePath(namespaceId, reference)
                    : reference.kind === 'qa'
                      ? qaReferencePath(namespaceId, reference)
                      : undefined
                const headingPath =
                  reference.kind === 'passage' ? reference.heading_path : undefined
                const body = (
                  <>
                  <Space size="small" wrap>
                    {reference.page !== null && (
                      <Typography.Text type="secondary" style={{ fontSize: fontSize.small }}>
                        {t('v3.namespace.pages.search.pageSingle', {
                          page: reference.page,
                        })}
                      </Typography.Text>
                    )}
                    {Array.isArray(headingPath) &&
                      headingPath.length > 0 && (
                        <Typography.Text style={{ fontSize: fontSize.small }}>
                          {headingPath.join(' / ')}
                        </Typography.Text>
                      )}
                  </Space>
                  {typeof reference.quote === 'string' && reference.quote !== '' && (
                    <Typography.Paragraph
                      type="secondary"
                      ellipsis={{ rows: 2 }}
                      style={{ margin: '2px 0 0', fontSize: fontSize.small }}
                    >
                      {reference.quote}
                    </Typography.Paragraph>
                  )}
                  </>
                )
                return sourcePath !== undefined ? (
                  <Link
                    key={reference.ref_public_id}
                    to={sourcePath}
                    style={{ color: color.textPrimary }}
                  >
                    {body}
                  </Link>
                ) : (
                  <div key={reference.ref_public_id}>{body}</div>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
