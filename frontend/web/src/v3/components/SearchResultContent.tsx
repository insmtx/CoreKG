import type { ReactNode } from 'react'
import { Typography } from 'antd'
import type { RetrievalContentBlockResponse, RetrievalItemResponse } from '@corekg/contracts'
import { space } from '../design/tokens'
import { AssetImage } from './AssetImage'

export function SearchResultContent({ item }: { item: RetrievalItemResponse }): ReactNode {
  const blocks = item.kind === 'passage' ? (item.content_blocks ?? []) : []
  if (blocks.length === 0) {
    return <div style={{ whiteSpace: 'pre-wrap' }}>{item.content}</div>
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
      {blocks.map((block, index) => (
        <ContentBlock key={`${block.block_id}-${index}`} block={block} />
      ))}
    </div>
  )
}

function ContentBlock({ block }: { block: RetrievalContentBlockResponse }): ReactNode {
  if (block.type === 'table' && block.table !== undefined) {
    return <TableBlock block={block} />
  }
  if (block.type === 'figure' && block.figure !== undefined) {
    return <FigureBlock block={block} />
  }
  if (typeof block.text === 'string' && block.text.trim() !== '') {
    return (
      <div
        style={{
          whiteSpace: 'pre-wrap',
          fontWeight: block.type === 'heading' ? 600 : undefined,
        }}
      >
        {block.text}
      </div>
    )
  }
  return null
}

function TableBlock({ block }: { block: RetrievalContentBlockResponse }): ReactNode {
  const table = block.table
  if (table === undefined) return null
  const rows = table.cells
  const headerCount = Math.min(Math.max(table.header_rows, 0), rows.length)
  const headerRows = rows.slice(0, headerCount)
  const bodyRows = rows.slice(headerCount)
  return (
    <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <table
        style={{
          borderCollapse: 'collapse',
          width: 'max-content',
          minWidth: '60%',
          fontSize: 13,
        }}
      >
        {headerRows.length > 0 && (
          <thead>
            {headerRows.map((row, rowIndex) => (
              <tr key={`h-${rowIndex}`}>
                {row.map((cell, cellIndex) => (
                  <th key={cellIndex} style={cellStyle(true)}>
                    {cell}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
        )}
        <tbody>
          {bodyRows.map((row, rowIndex) => (
            <tr key={`r-${rowIndex}`}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} style={cellStyle(false)}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function cellStyle(header: boolean): React.CSSProperties {
  return {
    border: '1px solid var(--color-border)',
    padding: '6px 8px',
    verticalAlign: 'top',
    textAlign: 'left',
    whiteSpace: 'pre-wrap',
    background: header ? 'var(--color-bg-page)' : undefined,
    fontWeight: header ? 600 : 400,
  }
}

function FigureBlock({ block }: { block: RetrievalContentBlockResponse }): ReactNode {
  const figure = block.figure
  if (figure === undefined) return null
  const caption = figure.caption || block.text || ''
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}>
      {figure.image_url !== null && (
        <AssetImage
          src={figure.image_url}
          alt={caption || block.block_id}
          style={{
            maxWidth: '100%',
            maxHeight: 420,
            width: 'auto',
            height: 'auto',
            borderRadius: 6,
            border: '1px solid var(--color-border)',
            objectFit: 'contain',
            alignSelf: 'flex-start',
          }}
        />
      )}
      {caption !== '' && (
        <Typography.Text type="secondary">{caption}</Typography.Text>
      )}
    </div>
  )
}
