import { useEffect, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tabs,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import type { LexiconEntryResponse } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { PageState } from '../../components/PageState'
import { space } from '../../design/tokens'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { LexiconImportModal } from './LexiconImportModal'
import type { LexiconKind } from '@/api/v3/domains/lexicon'
import {
  createLexicon,
  deleteLexicon,
  listLexicon,
  updateLexicon,
} from '@/api/v3/domains/lexicon'

const PAGE_SIZE = 10
const MAX_CHILDREN = 10
const PLUGIN_KEY = 'retrieval.lexicon'

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

function cleanChildren(values: string[]): string[] {
  const result: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (trimmed !== '' && !result.includes(trimmed)) result.push(trimmed)
  }
  return result
}

export function LexiconPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const kind: LexiconKind = searchParams.get('tab') === 'terms' ? 'terms' : 'synonyms'

  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const isAdmin = namespace?.is_admin === true
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const reloadPlugins = useNamespacePluginsStore((state) => state.reload)

  const [items, setItems] = useState<LexiconEntryResponse[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<LexiconEntryResponse | null>(null)
  const [word, setWord] = useState('')
  const [description, setDescription] = useState('')
  const [children, setChildren] = useState<string[]>([''])
  const [modalError, setModalError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [importOpen, setImportOpen] = useState(false)

  useEffect(() => {
    if (id === '') return
    if (pluginEntry === undefined || (!pluginEntry.loaded && !pluginEntry.loading)) {
      void loadPlugins(id)
    }
  }, [id, pluginEntry, loadPlugins])

  useEffect(() => {
    if (!isAdmin || id === '') return
    let cancelled = false
    setLoading(true)
    setError(null)
    void listLexicon(kind, id, {
      word: keyword === '' ? undefined : keyword,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    })
      .then((res) => {
        if (cancelled) return
        setItems(res.items)
        setTotal(res.total)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(reasonOf(caught, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, isAdmin, kind, keyword, page, reloadToken])

  if (!isAdmin) {
    return <PageState kind="forbidden" message={t('v3.namespace.pages.lexicon.forbidden')} />
  }
  if (pluginEntry === undefined || (!pluginEntry.loaded && pluginEntry.loading)) {
    return <PageState kind="loading" />
  }
  if (pluginEntry.error !== null) {
    return (
      <PageState
        kind="error"
        message={pluginEntry.error}
        onRetry={() => void reloadPlugins(id)}
      />
    )
  }
  const plugin = pluginEntry.items.find((item) => item.key === PLUGIN_KEY)
  const disabled = plugin !== undefined && !plugin.enabled
  const readOnly = disabled

  const switchTab = (next: string) => {
    setPage(1)
    setKeyword('')
    if (next === 'terms') {
      setSearchParams({ tab: 'terms' })
    } else {
      setSearchParams({})
    }
  }

  const refresh = () => setReloadToken((value) => value + 1)

  const openCreate = () => {
    setEditing(null)
    setWord('')
    setDescription('')
    setChildren([''])
    setModalError(null)
    setModalOpen(true)
  }

  const openEdit = (row: LexiconEntryResponse) => {
    setEditing(row)
    setWord(row.word)
    setDescription(row.description)
    setChildren(row.children.length > 0 ? row.children.map((child) => child.word) : [''])
    setModalError(null)
    setModalOpen(true)
  }

  const closeModal = () => {
    setModalOpen(false)
    setModalError(null)
  }

  const addChild = () => {
    if (children.length >= MAX_CHILDREN) {
      setModalError(t('v3.namespace.pages.lexicon.maxChildren'))
      return
    }
    setModalError(null)
    setChildren((value) => [...value, ''])
  }

  const removeChild = (index: number) => {
    setChildren((value) =>
      value.length <= 1 ? value : value.filter((_, itemIndex) => itemIndex !== index),
    )
  }

  const updateChild = (index: number, next: string) => {
    setChildren((value) => value.map((item, itemIndex) => (itemIndex === index ? next : item)))
  }

  const save = async () => {
    const trimmedWord = word.trim()
    if (trimmedWord === '') {
      setModalError(t('v3.namespace.pages.lexicon.wordRequired'))
      return
    }
    const childWords = cleanChildren(children)
    if (kind === 'synonyms' && childWords.length > MAX_CHILDREN) {
      setModalError(t('v3.namespace.pages.lexicon.maxChildren'))
      return
    }
    setSaving(true)
    setModalError(null)
    try {
      if (kind === 'synonyms') {
        const payload = {
          namespace_id: id,
          word: trimmedWord,
          child_words: childWords,
        }
        if (editing === null) {
          await createLexicon('synonyms', payload)
        } else {
          await updateLexicon('synonyms', editing.id, payload)
        }
      } else {
        const payload = {
          namespace_id: id,
          word: trimmedWord,
          description: description.trim(),
        }
        if (editing === null) {
          await createLexicon('terms', payload)
        } else {
          await updateLexicon('terms', editing.id, payload)
        }
      }
      message.success(t('v3.namespace.pages.lexicon.saved'))
      setModalOpen(false)
      refresh()
    } catch (caught) {
      setModalError(
        t('v3.namespace.pages.lexicon.saveFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setSaving(false)
    }
  }

  const remove = async (row: LexiconEntryResponse) => {
    try {
      await deleteLexicon(kind, id, row.id)
      message.success(t('v3.namespace.pages.lexicon.deleted'))
      refresh()
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.lexicon.deleteFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    }
  }

  const columns: TableProps<LexiconEntryResponse>['columns'] = [
    { title: t('v3.namespace.pages.lexicon.columnWord'), dataIndex: 'word', key: 'word' },
    ...(kind === 'synonyms'
      ? [
          {
            title: t('v3.namespace.pages.lexicon.columnChildren'),
            key: 'children',
            render: (_: unknown, row: LexiconEntryResponse) =>
              row.children.map((child) => child.word).join('、'),
          },
        ]
      : [
          {
            title: t('v3.namespace.pages.lexicon.columnDescription'),
            dataIndex: 'description',
            key: 'description',
          },
        ]),
    {
      title: t('v3.namespace.pages.lexicon.columnCreatedAt'),
      dataIndex: 'created_at',
      key: 'created_at',
    },
    ...(readOnly
      ? []
      : [
          {
            title: t('v3.namespace.pages.lexicon.columnActions'),
            key: 'actions',
            render: (_: unknown, row: LexiconEntryResponse) => (
              <Space>
                <Button type="link" size="small" onClick={() => openEdit(row)}>
                  {t('v3.namespace.pages.lexicon.edit')}
                </Button>
                <Popconfirm
                  title={t('v3.namespace.pages.lexicon.deleteConfirmTitle')}
                  description={t('v3.namespace.pages.lexicon.deleteConfirm')}
                  okText={t('v3.namespace.pages.lexicon.delete')}
                  cancelText={t('v3.namespace.pages.lexicon.cancel')}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void remove(row)}
                >
                  <Button type="link" size="small" danger>
                    {t('v3.namespace.pages.lexicon.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]),
  ]

  const createLabel =
    kind === 'synonyms'
      ? t('v3.namespace.pages.lexicon.createSynonym')
      : t('v3.namespace.pages.lexicon.createTerm')
  const modalTitle =
    editing === null
      ? kind === 'synonyms'
        ? t('v3.namespace.pages.lexicon.createSynonymTitle')
        : t('v3.namespace.pages.lexicon.createTermTitle')
      : kind === 'synonyms'
        ? t('v3.namespace.pages.lexicon.editSynonymTitle')
        : t('v3.namespace.pages.lexicon.editTermTitle')

  const isEmpty = !loading && error === null && items.length === 0

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3}>{t('v3.namespace.pages.lexicon.title')}</Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.lexicon.subtitle')}</p>
        </div>
        <div className="v3-page-actions">
          {!readOnly && (
            <Button onClick={() => setImportOpen(true)}>
              {t('v3.namespace.pages.lexicon.importButton')}
            </Button>
          )}
          {!readOnly && (
            <Button type="primary" onClick={openCreate}>
              {createLabel}
            </Button>
          )}
        </div>
      </div>

      {disabled && <DisabledPluginNotice namespaceId={id} pluginKey={PLUGIN_KEY} />}

      <Tabs
        activeKey={kind}
        onChange={switchTab}
        items={[
          { key: 'synonyms', label: t('v3.namespace.pages.lexicon.tabSynonyms') },
          { key: 'terms', label: t('v3.namespace.pages.lexicon.tabTerms') },
        ]}
      />

      <Input.Search
        aria-label={t('v3.namespace.pages.lexicon.searchPlaceholder')}
        placeholder={t('v3.namespace.pages.lexicon.searchPlaceholder')}
        allowClear
        style={{ maxWidth: 320, marginBottom: space.md }}
        onSearch={(value) => {
          setPage(1)
          setKeyword(value.trim())
        }}
      />

      {loading ? (
        <PageState kind="loading" />
      ) : error !== null ? (
        <PageState kind="error" message={error} onRetry={refresh} />
      ) : isEmpty ? (
        <PageState
          kind="empty"
          title={
            kind === 'synonyms'
              ? t('v3.namespace.pages.lexicon.emptySynonyms')
              : t('v3.namespace.pages.lexicon.emptyTerms')
          }
        />
      ) : (
        <Table<LexiconEntryResponse>
          rowKey="id"
          columns={columns}
          dataSource={items}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: setPage,
          }}
        />
      )}

      {modalOpen && (
        <Modal
          open
          title={modalTitle}
          okText={t('v3.namespace.pages.lexicon.save')}
          cancelText={t('v3.namespace.pages.lexicon.cancel')}
          confirmLoading={saving}
          onOk={() => void save()}
          onCancel={closeModal}
        >
          {modalError !== null && (
            <Alert
              type="error"
              showIcon
              message={modalError}
              style={{ marginBottom: space.md }}
            />
          )}
          <Form layout="vertical">
            <Form.Item label={t('v3.namespace.pages.lexicon.wordLabel')} required>
              <Input
                aria-label={t('v3.namespace.pages.lexicon.wordLabel')}
                maxLength={64}
                value={word}
                onChange={(event) => setWord(event.target.value)}
              />
            </Form.Item>
            {kind === 'synonyms' ? (
              <Form.Item
                label={t('v3.namespace.pages.lexicon.childrenLabel')}
                help={t('v3.namespace.pages.lexicon.maxChildren')}
              >
                <Space direction="vertical" style={{ width: '100%' }} size={space.sm}>
                  {children.map((child, index) => {
                    const label = t('v3.namespace.pages.lexicon.childInputAria', {
                      index: index + 1,
                    })
                    return (
                      <Space key={index} style={{ width: '100%' }}>
                        <Input
                          aria-label={label}
                          placeholder={t('v3.namespace.pages.lexicon.childPlaceholder')}
                          maxLength={64}
                          value={child}
                          onChange={(event) => updateChild(index, event.target.value)}
                        />
                        {children.length > 1 && (
                          <Button onClick={() => removeChild(index)}>
                            {t('v3.namespace.pages.lexicon.removeChild')}
                          </Button>
                        )}
                      </Space>
                    )
                  })}
                  <Button
                    type="dashed"
                    disabled={children.length >= MAX_CHILDREN}
                    onClick={addChild}
                  >
                    {t('v3.namespace.pages.lexicon.addChild')}
                  </Button>
                </Space>
              </Form.Item>
            ) : (
              <Form.Item label={t('v3.namespace.pages.lexicon.descriptionLabel')}>
                <Input
                  aria-label={t('v3.namespace.pages.lexicon.descriptionLabel')}
                  placeholder={t('v3.namespace.pages.lexicon.descriptionPlaceholder')}
                  maxLength={255}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </Form.Item>
            )}
          </Form>
        </Modal>
      )}

      {!readOnly && importOpen && (
        <LexiconImportModal
          kind={kind}
          namespaceId={id}
          onClose={() => setImportOpen(false)}
          onImported={refresh}
        />
      )}
    </div>
  )
}
