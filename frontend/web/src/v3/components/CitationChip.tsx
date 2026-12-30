import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Popover, Space, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { color, fontSize, radius, space } from '../design/tokens'
import {
  chatReferencePath,
  qaReferencePath,
  referenceHeadingTail,
  shortReferenceId,
  type ChatReferenceItem,
} from './chat-reference'

export interface CitationChipProps {
  index: number
  namespaceId: string
  reference: ChatReferenceItem | undefined
}

/** Inline `[n]` marker that opens the exact source quote in place. */
export function CitationChip({
  index,
  namespaceId,
  reference,
}: CitationChipProps): ReactNode {
  const { t } = useTranslation('pages')
  if (reference === undefined) {
    return <sup>[{index}]</sup>
  }
  const docId = reference.kind === 'passage' ? (reference.document_public_id ?? '') : ''
  const isQa = reference.kind === 'qa'
  const sourcePath =
    reference.kind === 'passage' && docId !== ''
      ? chatReferencePath(namespaceId, reference)
      : reference.kind === 'qa'
        ? qaReferencePath(namespaceId, reference)
        : undefined
  const tail = referenceHeadingTail(reference)
  const content = (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: space.xs,
        maxWidth: 380,
      }}
    >
      <Space size="small" wrap>
        <Tag color="purple" style={{ marginInlineEnd: 0 }}>
          [{index}]
        </Tag>
        {isQa && (
          <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
            {t('v3.namespace.pages.search.qaReference')}
          </Tag>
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
        <div
          style={{
            maxHeight: 220,
            overflowY: 'auto',
            padding: space.sm,
            border: `1px solid ${color.border}`,
            borderRadius: radius.control,
            background: color.bgPage,
            color: color.textPrimary,
            fontSize: fontSize.small,
            lineHeight: 1.7,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {reference.quote}
        </div>
      )}
      {sourcePath !== undefined && (
        <Link to={sourcePath}>{t('v3.namespace.pages.search.locateSource')}</Link>
      )}
    </div>
  )
  return (
    <Popover
      title={
        isQa
          ? t('v3.namespace.pages.search.qaReference')
          : docId !== ''
            ? t('v3.namespace.pages.search.documentReference', {
                id: shortReferenceId(docId),
              })
            : reference.type
      }
      content={content}
      trigger={['hover', 'click']}
    >
      <sup
        data-citation-index={index}
        style={{
          marginLeft: 1,
          color: color.primary,
          fontSize: fontSize.small,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        [{index}]
      </sup>
    </Popover>
  )
}
