import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams, useParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tabs,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import type { TagGroupResponse, TagResponse } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { PageState } from '../../components/PageState'
import { space } from '../../design/tokens'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { TagsImportModal } from './TagsImportModal'
import {
  createTag,
  createTagGroup,
  deleteTag,
  deleteTagGroup,
  listTagGroups,
  listTags,
  updateTag,
  updateTagGroup,
} from '@/api/v3/domains/tags'

const PAGE_SIZE = 10
const PLUGIN_KEY = 'document.tags'

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

export function TagsPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = searchParams.get('tab') === 'tags' ? 'tags' : 'groups'

  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const isAdmin = namespace?.is_admin === true
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const reloadPlugins = useNamespacePluginsStore((state) => state.reload)

  const [groups, setGroups] = useState<TagGroupResponse[]>([])
  const [groupTotal, setGroupTotal] = useState(0)
  const [tags, setTags] = useState<TagResponse[]>([])
  const [tagTotal, setTagTotal] = useState(0)
  const [allGroups, setAllGroups] = useState<TagGroupResponse[]>([])
  const [page, setPage] = useState(1)
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const [modalOpen, setModalOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<TagGroupResponse | null>(null)
  const [editingTag, setEditingTag] = useState<TagResponse | null>(null)
  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState<string | undefined>(undefined)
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
    if (!isAdmin || id === '' || tab !== 'tags') return
    let cancelled = false
    void listTagGroups(id, { limit: 100 })
      .then((res) => {
        if (!cancelled) setAllGroups(res.items)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [id, isAdmin, tab, reloadToken])

  useEffect(() => {
    if (!isAdmin || id === '') return
    let cancelled = false
    setLoading(true)
    setError(null)
    const run = async () => {
      try {
        if (tab === 'groups') {
          const res = await listTagGroups(id, {
            name: keyword === '' ? undefined : keyword,
            limit: PAGE_SIZE,
            offset: (page - 1) * PAGE_SIZE,
          })
          if (!cancelled) {
            setGroups(res.items)
            setGroupTotal(res.total)
          }
        } else {
          const res = await listTags(id, {
            name: keyword === '' ? undefined : keyword,
            limit: PAGE_SIZE,
            offset: (page - 1) * PAGE_SIZE,
          })
          if (!cancelled) {
            setTags(res.items)
            setTagTotal(res.total)
          }
        }
      } catch (caught) {
        if (!cancelled) setError(reasonOf(caught, '加载失败'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [id, isAdmin, tab, keyword, page, reloadToken])

  if (!isAdmin) {
    return <PageState kind="forbidden" message={t('v3.namespace.pages.tags.forbidden')} />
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
    if (next === 'groups') {
      setSearchParams({})
    } else {
      setSearchParams({ tab: next })
    }
  }

  const refresh = () => setReloadToken((value) => value + 1)

  const openCreateGroup = () => {
    setEditingGroup(null)
    setEditingTag(null)
    setName('')
    setModalError(null)
    setModalOpen(true)
  }

  const openEditGroup = (row: TagGroupResponse) => {
    setEditingGroup(row)
    setEditingTag(null)
    setName(row.name)
    setModalError(null)
    setModalOpen(true)
  }

  const openCreateTag = () => {
    setEditingGroup(null)
    setEditingTag(null)
    setName('')
    setGroupId(undefined)
    setModalError(null)
    setModalOpen(true)
  }

  const openEditTag = (row: TagResponse) => {
    setEditingGroup(null)
    setEditingTag(row)
    setName(row.name)
    setGroupId(row.group_id)
    setModalError(null)
    setModalOpen(true)
  }

  const closeModal = () => {
    setModalOpen(false)
    setModalError(null)
  }

  const save = async () => {
    const trimmed = name.trim()
    if (trimmed === '') {
      setModalError(t('v3.namespace.pages.tags.nameRequired'))
      return
    }
    if (tab === 'tags' && (groupId === undefined || groupId === '')) {
      setModalError(t('v3.namespace.pages.tags.groupRequired'))
      return
    }
    setSaving(true)
    setModalError(null)
    try {
      if (tab === 'groups') {
        if (editingGroup === null) {
          await createTagGroup(id, trimmed)
        } else {
          await updateTagGroup(id, editingGroup.id, trimmed)
        }
      } else if (editingTag === null) {
        await createTag(id, { name: trimmed, group_id: groupId ?? '' })
      } else {
        await updateTag(id, editingTag.id, { name: trimmed, group_id: groupId ?? '' })
      }
      message.success(t('v3.namespace.pages.tags.saved'))
      setModalOpen(false)
      refresh()
    } catch (caught) {
      setModalError(
        t('v3.namespace.pages.tags.saveFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setSaving(false)
    }
  }

  const removeGroup = async (row: TagGroupResponse) => {
    try {
      await deleteTagGroup(id, row.id)
      message.success(t('v3.namespace.pages.tags.deleted'))
      refresh()
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.tags.deleteFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    }
  }

  const removeTag = async (row: TagResponse) => {
    try {
      await deleteTag(id, row.id)
      message.success(t('v3.namespace.pages.tags.deleted'))
      refresh()
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.tags.deleteFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    }
  }

  const groupColumns: TableProps<TagGroupResponse>['columns'] = [
    { title: t('v3.namespace.pages.tags.columnName'), dataIndex: 'name', key: 'name' },
    {
      title: t('v3.namespace.pages.tags.columnCreatedAt'),
      dataIndex: 'created_at',
      key: 'created_at',
    },
    ...(readOnly
      ? []
      : [
          {
            title: t('v3.namespace.pages.tags.columnActions'),
            key: 'actions',
            render: (_: unknown, row: TagGroupResponse) => (
              <Space>
                <Button type="link" size="small" onClick={() => openEditGroup(row)}>
                  {t('v3.namespace.pages.tags.edit')}
                </Button>
                <Popconfirm
                  title={t('v3.namespace.pages.tags.deleteConfirmTitle')}
                  description={t('v3.namespace.pages.tags.deleteGroupConfirm')}
                  okText={t('v3.namespace.pages.tags.delete')}
                  cancelText={t('v3.namespace.pages.tags.cancel')}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void removeGroup(row)}
                >
                  <Button type="link" size="small" danger>
                    {t('v3.namespace.pages.tags.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]),
  ]

  const tagColumns: TableProps<TagResponse>['columns'] = [
    { title: t('v3.namespace.pages.tags.columnName'), dataIndex: 'name', key: 'name' },
    {
      title: t('v3.namespace.pages.tags.columnGroup'),
      dataIndex: 'group_name',
      key: 'group_name',
    },
    {
      title: t('v3.namespace.pages.tags.columnCreatedAt'),
      dataIndex: 'created_at',
      key: 'created_at',
    },
    ...(readOnly
      ? []
      : [
          {
            title: t('v3.namespace.pages.tags.columnActions'),
            key: 'actions',
            render: (_: unknown, row: TagResponse) => (
              <Space>
                <Button type="link" size="small" onClick={() => openEditTag(row)}>
                  {t('v3.namespace.pages.tags.edit')}
                </Button>
                <Popconfirm
                  title={t('v3.namespace.pages.tags.deleteConfirmTitle')}
                  description={t('v3.namespace.pages.tags.deleteTagConfirm')}
                  okText={t('v3.namespace.pages.tags.delete')}
                  cancelText={t('v3.namespace.pages.tags.cancel')}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void removeTag(row)}
                >
                  <Button type="link" size="small" danger>
                    {t('v3.namespace.pages.tags.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]),
  ]

  const modalTitle =
    tab === 'groups'
      ? editingGroup === null
        ? t('v3.namespace.pages.tags.createGroupTitle')
        : t('v3.namespace.pages.tags.editGroupTitle')
      : editingTag === null
        ? t('v3.namespace.pages.tags.createTagTitle')
        : t('v3.namespace.pages.tags.editTagTitle')

  const currentItems = tab === 'groups' ? groups : tags
  const isEmpty = !loading && error === null && currentItems.length === 0

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3}>{t('v3.namespace.pages.tags.title')}</Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.tags.subtitle')}</p>
        </div>
        <div className="v3-page-actions">
          {!readOnly && (
            <>
              <Button onClick={() => setImportOpen(true)}>
                {t('v3.namespace.pages.tags.importButton')}
              </Button>
              {tab === 'groups' ? (
                <Button type="primary" onClick={openCreateGroup}>
                  {t('v3.namespace.pages.tags.createGroup')}
                </Button>
              ) : (
                <Button type="primary" onClick={openCreateTag}>
                  {t('v3.namespace.pages.tags.createTag')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {disabled && <DisabledPluginNotice namespaceId={id} pluginKey={PLUGIN_KEY} />}

      <Tabs
        activeKey={tab}
        onChange={switchTab}
        items={[
          { key: 'groups', label: t('v3.namespace.pages.tags.tabGroups') },
          { key: 'tags', label: t('v3.namespace.pages.tags.tabTags') },
        ]}
      />

      <Input.Search
        aria-label={t('v3.namespace.pages.tags.searchPlaceholder')}
        placeholder={t('v3.namespace.pages.tags.searchPlaceholder')}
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
            tab === 'groups'
              ? t('v3.namespace.pages.tags.emptyGroups')
              : t('v3.namespace.pages.tags.emptyTags')
          }
        />
      ) : tab === 'groups' ? (
        <Table<TagGroupResponse>
          rowKey="id"
          columns={groupColumns}
          dataSource={groups}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total: groupTotal,
            showSizeChanger: false,
            onChange: setPage,
          }}
        />
      ) : (
        <Table<TagResponse>
          rowKey="id"
          columns={tagColumns}
          dataSource={tags}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total: tagTotal,
            showSizeChanger: false,
            onChange: setPage,
          }}
        />
      )}

      {modalOpen && (
        <Modal
          open
          title={modalTitle}
          okText={t('v3.namespace.pages.tags.save')}
          cancelText={t('v3.namespace.pages.tags.cancel')}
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
            <Form.Item label={t('v3.namespace.pages.tags.nameLabel')} required>
              <Input
                aria-label={t('v3.namespace.pages.tags.nameLabel')}
                placeholder={t('v3.namespace.pages.tags.namePlaceholder')}
                maxLength={64}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Form.Item>
            {tab === 'tags' && (
              <Form.Item label={t('v3.namespace.pages.tags.groupLabel')} required>
                <Select
                  aria-label={t('v3.namespace.pages.tags.groupLabel')}
                  placeholder={t('v3.namespace.pages.tags.groupPlaceholder')}
                  value={groupId}
                  options={allGroups.map((group) => ({ label: group.name, value: group.id }))}
                  onChange={(value) => setGroupId(value)}
                />
              </Form.Item>
            )}
          </Form>
        </Modal>
      )}

      {!readOnly && importOpen && (
        <TagsImportModal
          namespaceId={id}
          onClose={() => setImportOpen(false)}
          onImported={refresh}
        />
      )}
    </div>
  )
}
