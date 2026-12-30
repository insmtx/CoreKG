import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Alert, Button, Card, Input, Space, Table, Tag, Typography } from 'antd'
import type { TableProps } from 'antd'
import type {
  ExcelAskResponse,
  ExcelColumnResponse,
  ExcelRowsResponse,
  ExcelSheetResponse,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { PageState } from '../../components/PageState'
import { color, fontSize, radius, space } from '../../design/tokens'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { askExcel, listExcelRows, listExcelSheets } from '@/api/v3/domains/excel-v3'

const PAGE_SIZE = 50
const PLUGIN_KEY = 'document.excel'

interface SheetRow {
  key: string
  values: string[]
}

interface ResultRow {
  key: string
  values: string[]
}

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

export function ExcelPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const [searchParams, setSearchParams] = useSearchParams()
  const targetSheetId = searchParams.get('sheet') ?? ''
  const targetDocumentId = searchParams.get('document') ?? ''
  const rawTargetRow = Number(searchParams.get('row') ?? '')
  const targetRow =
    Number.isInteger(rawTargetRow) && rawTargetRow > 0 ? rawTargetRow : null
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)

  const [sheets, setSheets] = useState<ExcelSheetResponse[]>([])
  const [sheetsLoading, setSheetsLoading] = useState(true)
  const [sheetsError, setSheetsError] = useState<string | null>(null)
  const [sheetsToken, setSheetsToken] = useState(0)
  const [selectedSheetId, setSelectedSheetId] = useState<string | null>(null)

  const [rows, setRows] = useState<ExcelRowsResponse | null>(null)
  const [rowsLoading, setRowsLoading] = useState(false)
  const [rowsError, setRowsError] = useState<string | null>(null)
  const [rowsToken, setRowsToken] = useState(0)
  const [page, setPage] = useState(() =>
    targetRow === null ? 1 : Math.floor((targetRow - 1) / PAGE_SIZE) + 1,
  )

  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState<string | null>(null)
  const [result, setResult] = useState<ExcelAskResponse | null>(null)

  useEffect(() => {
    if (id === '') return
    if (pluginEntry === undefined || (!pluginEntry.loaded && !pluginEntry.loading)) {
      void loadPlugins(id)
    }
  }, [id, pluginEntry, loadPlugins])

  useEffect(() => {
    if (id === '') return
    let cancelled = false
    setSheetsLoading(true)
    setSheetsError(null)
    void listExcelSheets({ namespaceId: id })
      .then((res) => {
        if (cancelled) return
        setSheets(res.items)
        setSelectedSheetId((current) => {
          if (targetSheetId !== '' && res.items.some((item) => item.id === targetSheetId)) {
            return targetSheetId
          }
          if (targetDocumentId !== '') {
            const fromDocument = res.items.find((item) => item.document_id === targetDocumentId)
            if (fromDocument !== undefined) return fromDocument.id
          }
          if (current !== null && res.items.some((item) => item.id === current)) {
            return current
          }
          return res.items[0]?.id ?? null
        })
      })
      .catch((caught: unknown) => {
        if (!cancelled) setSheetsError(reasonOf(caught, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setSheetsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, sheetsToken, targetSheetId, targetDocumentId])

  useEffect(() => {
    if (targetRow !== null) {
      setPage(Math.floor((targetRow - 1) / PAGE_SIZE) + 1)
    }
  }, [targetRow, targetSheetId])

  useEffect(() => {
    if (selectedSheetId === null) {
      setRows(null)
      return
    }
    let cancelled = false
    setRowsLoading(true)
    setRowsError(null)
    void listExcelRows(selectedSheetId, (page - 1) * PAGE_SIZE, PAGE_SIZE)
      .then((res) => {
        if (!cancelled) setRows(res)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setRowsError(reasonOf(caught, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setRowsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedSheetId, page, rowsToken])

  const pluginLoaded = pluginEntry?.loaded === true
  const plugin = pluginEntry?.items.find((item) => item.key === PLUGIN_KEY)
  const enabled = plugin?.enabled === true
  const showDisabled = pluginLoaded && !enabled

  const groups = useMemo(() => {
    const map = new Map<string, ExcelSheetResponse[]>()
    for (const sheet of sheets) {
      const list = map.get(sheet.document_title) ?? []
      list.push(sheet)
      map.set(sheet.document_title, list)
    }
    return Array.from(map.entries())
  }, [sheets])

  const selectedSheet = sheets.find((sheet) => sheet.id === selectedSheetId) ?? null

  const selectSheet = (sheetId: string) => {
    if (targetSheetId !== '' || targetDocumentId !== '' || targetRow !== null) {
      const next = new URLSearchParams(searchParams)
      next.delete('sheet')
      next.delete('document')
      next.delete('row')
      setSearchParams(next, { replace: true })
    }
    setSelectedSheetId(sheetId)
    setPage(1)
    setResult(null)
    setAskError(null)
  }

  const highlightedRow =
    targetRow !== null &&
    selectedSheet !== null &&
    (targetSheetId === '' || selectedSheet.id === targetSheetId)
      ? targetRow
      : null

  const submitAsk = async () => {
    if (selectedSheetId === null || question.trim() === '') return
    setAsking(true)
    setAskError(null)
    try {
      const res = await askExcel({
        namespace_id: id,
        sheet_ids: [selectedSheetId],
        question: question.trim(),
      })
      setResult(res)
    } catch (caught) {
      setAskError(
        t('v3.namespace.pages.excel.askError', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setAsking(false)
    }
  }

  const dataColumns: TableProps<SheetRow>['columns'] = useMemo(() => {
    const columns: ExcelColumnResponse[] = rows?.columns ?? selectedSheet?.columns ?? []
    return columns.map((column, index) => ({
      title: column.source_name.trim() === '' ? column.name : column.source_name,
      key: column.name || String(index),
      render: (_: unknown, row: SheetRow) => row.values[index] ?? '',
    }))
  }, [rows, selectedSheet])

  const dataSource: SheetRow[] = (rows?.rows ?? []).map((values, index) => ({
    key: String((rows?.offset ?? 0) + index),
    values,
  }))

  const resultColumns: TableProps<ResultRow>['columns'] = (result?.columns ?? []).map(
    (column, index) => ({
      title: column,
      key: `${column}-${index}`,
      render: (_: unknown, row: ResultRow) => row.values[index] ?? '',
    }),
  )

  const resultSource: ResultRow[] = (result?.rows ?? []).map((values, index) => ({
    key: String(index),
    values,
  }))

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3}>{t('v3.namespace.pages.excel.title')}</Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.excel.subtitle')}</p>
        </div>
      </div>

      {showDisabled && <DisabledPluginNotice namespaceId={id} pluginKey={PLUGIN_KEY} />}

      {sheetsLoading ? (
        <PageState kind="loading" />
      ) : sheetsError !== null ? (
        <PageState
          kind="error"
          message={t('v3.namespace.pages.excel.loadError', { reason: sheetsError })}
          onRetry={() => setSheetsToken((value) => value + 1)}
        />
      ) : sheets.length === 0 ? (
        <PageState
          kind="empty"
          title={t('v3.namespace.pages.excel.empty')}
          action={
            <Space direction="vertical" align="center">
              <Typography.Text type="secondary">
                {t('v3.namespace.pages.excel.emptyHint')}
              </Typography.Text>
              <Link to={`/namespaces/${encodeURIComponent(id)}/docs`}>
                {t('v3.namespace.pages.excel.goDocs')}
              </Link>
            </Space>
          }
        />
      ) : (
        <div
          style={{
            display: 'flex',
            gap: space.lg,
            flexWrap: 'wrap',
            alignItems: 'flex-start',
          }}
        >
          <aside
            aria-label={t('v3.namespace.pages.excel.sheetsTitle')}
            style={{
              minWidth: 220,
              flex: '0 0 240px',
              display: 'flex',
              flexDirection: 'column',
              gap: space.md,
              padding: space.md,
              background: color.bgSurface,
              border: `1px solid ${color.border}`,
              borderRadius: radius.card,
            }}
          >
            <Typography.Text strong>
              {t('v3.namespace.pages.excel.sheetsTitle')}
            </Typography.Text>
            {groups.map(([title, items]) => (
              <div
                key={title}
                style={{ display: 'flex', flexDirection: 'column', gap: space.xs }}
              >
                <Typography.Text type="secondary">{title}</Typography.Text>
                {items.map((sheet) => {
                  const active = sheet.id === selectedSheetId
                  return (
                    <Button
                      key={sheet.id}
                      type={active ? 'primary' : 'text'}
                      block
                      style={{ textAlign: 'left' }}
                      onClick={() => selectSheet(sheet.id)}
                    >
                      {sheet.name}
                    </Button>
                  )
                })}
              </div>
            ))}
          </aside>

          <section
            style={{ flex: '1 1 420px', minWidth: 0 }}
            data-highlighted-row={highlightedRow ?? undefined}
          >
            {selectedSheet === null ? (
              <PageState kind="empty" title={t('v3.namespace.pages.excel.selectSheetHint')} />
            ) : (
              <>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: space.sm,
                    marginBottom: space.md,
                    flexWrap: 'wrap',
                  }}
                >
                  <Typography.Title level={4} style={{ margin: 0 }}>
                    {selectedSheet.document_title} / {selectedSheet.name}
                  </Typography.Title>
                  <Tag>
                    {t('v3.namespace.pages.excel.totalRows', {
                      total: rows?.total ?? selectedSheet.total_rows,
                    })}
                  </Tag>
                </div>
                {rowsLoading ? (
                  <PageState kind="loading" rows={3} />
                ) : rowsError !== null ? (
                  <PageState
                    kind="error"
                    message={t('v3.namespace.pages.excel.loadError', { reason: rowsError })}
                    onRetry={() => setRowsToken((value) => value + 1)}
                  />
                ) : rows === null || rows.rows.length === 0 ? (
                  <PageState kind="empty" title={t('v3.namespace.pages.excel.rowsEmpty')} />
                ) : (
                  <Table<SheetRow>
                    rowKey="key"
                    size="small"
                    columns={dataColumns}
                    dataSource={dataSource}
                    onRow={(record) =>
                      highlightedRow !== null && Number(record.key) + 1 === highlightedRow
                        ? { style: { background: '#fffbe6' } }
                        : {}
                    }
                    scroll={{ x: 'max-content' }}
                    pagination={{
                      current: page,
                      pageSize: PAGE_SIZE,
                      total: rows.total,
                      showSizeChanger: false,
                      onChange: (next) => setPage(next),
                    }}
                  />
                )}
              </>
            )}
          </section>
        </div>
      )}

      {!showDisabled && selectedSheet !== null && (
        <Card
          size="small"
          title={t('v3.namespace.pages.excel.askTitle')}
          style={{ marginTop: space.lg }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
            <div style={{ display: 'flex', gap: space.sm, alignItems: 'flex-start' }}>
              <Input.TextArea
                aria-label={t('v3.namespace.pages.excel.askPlaceholder')}
                placeholder={t('v3.namespace.pages.excel.askPlaceholder')}
                rows={3}
                maxLength={2000}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                style={{
                  flex: 1,
                  padding: space.sm,
                  font: 'inherit',
                  border: `1px solid ${color.border}`,
                  borderRadius: radius.control,
                }}
              />
              <Button
                type="primary"
                loading={asking}
                disabled={question.trim() === ''}
                onClick={() => void submitAsk()}
              >
                {asking
                  ? t('v3.namespace.pages.excel.asking')
                  : t('v3.namespace.pages.excel.askSubmit')}
              </Button>
            </div>

            {askError !== null && (
              <Alert
                type="error"
                showIcon
                message={askError}
                action={
                  <Button size="small" onClick={() => void submitAsk()}>
                    {t('v3.namespace.pages.excel.retry')}
                  </Button>
                }
              />
            )}

            {result !== null && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
                <div>
                  <Typography.Title level={5} style={{ marginTop: 0 }}>
                    {t('v3.namespace.pages.excel.answerTitle')}
                  </Typography.Title>
                  <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}>
                    {result.answer}
                  </Typography.Paragraph>
                </div>
                {result.sheets.length > 0 && (
                  <Typography.Text type="secondary">
                    {t('v3.namespace.pages.excel.referencedSheets', {
                      sheets: result.sheets.map((sheet) => sheet.name).join('、'),
                    })}
                  </Typography.Text>
                )}
                <div>
                  <Typography.Title level={5}>
                    {t('v3.namespace.pages.excel.sqlTitle')}
                  </Typography.Title>
                  <pre
                    style={{
                      margin: 0,
                      padding: space.md,
                      overflowX: 'auto',
                      background: color.bgPage,
                      borderRadius: radius.control,
                      fontSize: fontSize.small,
                    }}
                  >
                    <code>{result.sql}</code>
                  </pre>
                </div>
                <div>
                  <Typography.Title level={5}>
                    {t('v3.namespace.pages.excel.resultTitle')}
                  </Typography.Title>
                  <Table<ResultRow>
                    rowKey="key"
                    size="small"
                    columns={resultColumns}
                    dataSource={resultSource}
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                  />
                </div>
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  )
}
