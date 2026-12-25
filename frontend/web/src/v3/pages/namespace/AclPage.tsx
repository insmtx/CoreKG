import { useEffect, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Form,
  Select,
  Space,
  Tabs,
  Typography,
} from 'antd'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { DocumentResponse, MemberResponse } from '@corekg/contracts'
import { PageState } from '../../components/PageState'
import { space } from '../../design/tokens'
import { useNamespaceStore } from '../../namespace/store'
import { HttpError } from '@/api/v3/client'
import { listMembers } from '@/api/v3/domains/members'
import {
  getDocumentAcl,
  listDocuments,
  updateDocumentAcl,
  type DocumentAcl,
} from '@/api/v3/domains/documents'
import {
  getNamespaceAcl,
  updateNamespaceAcl,
  type NamespaceAcl,
} from '@/api/v3/domains/namespaces'

interface Failure {
  kind: 'forbidden' | 'error'
  message?: string
}

interface NamespaceAclForm {
  public_scope: 'company' | 'custom'
  manager_ids: string[]
  scope_ids: string[]
}

interface DocumentAclForm {
  bans: string[]
}

function failureOf(
  caught: unknown,
  fallbackKey:
    | 'v3.namespace.pages.acl.membersLoadError'
    | 'v3.namespace.pages.acl.loadError'
    | 'v3.namespace.pages.acl.loadDocumentsError',
  t: TFunction<'pages'>,
): Failure {
  if (caught instanceof HttpError && caught.status === 403) {
    return { kind: 'forbidden' }
  }
  return {
    kind: 'error',
    message: t(fallbackKey, {
      reason: caught instanceof Error && caught.message !== '' ? caught.message : '',
    }),
  }
}

export function AclPage(): ReactNode {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const { id = '' } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = searchParams.get('tab') === 'document' ? 'document' : 'namespace'
  const docParam = searchParams.get('doc') ?? ''
  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const isAdmin = namespace?.is_admin === true

  const [nsForm] = Form.useForm<NamespaceAclForm>()
  const [docForm] = Form.useForm<DocumentAclForm>()

  const [members, setMembers] = useState<MemberResponse[]>([])
  const [membersLoading, setMembersLoading] = useState(true)
  const [membersFailure, setMembersFailure] = useState<Failure | null>(null)
  const [namespaceAcl, setNamespaceAcl] = useState<NamespaceAcl | null>(null)
  const [nsLoading, setNsLoading] = useState(true)
  const [nsFailure, setNsFailure] = useState<Failure | null>(null)
  const [nsSaving, setNsSaving] = useState(false)
  const [nsSaveError, setNsSaveError] = useState<string | null>(null)

  const [documents, setDocuments] = useState<DocumentResponse[]>([])
  const [docsLoading, setDocsLoading] = useState(true)
  const [docsFailure, setDocsFailure] = useState<Failure | null>(null)
  const [docAcl, setDocAcl] = useState<DocumentAcl | null>(null)
  const [docLoading, setDocLoading] = useState(false)
  const [docFailure, setDocFailure] = useState<Failure | null>(null)
  const [docSaving, setDocSaving] = useState(false)
  const [docSaveError, setDocSaveError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const selectedDoc = docParam !== '' ? docParam : (documents[0]?.id ?? '')

  useEffect(() => {
    if (!isAdmin || id === '') return
    let cancelled = false
    setMembersLoading(true)
    setMembersFailure(null)
    void listMembers({ limit: 100 })
      .then((body) => {
        if (!cancelled) setMembers(body.items)
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setMembersFailure(
            failureOf(caught, 'v3.namespace.pages.acl.membersLoadError', t),
          )
        }
      })
      .finally(() => {
        if (!cancelled) setMembersLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, isAdmin, reloadToken, t])

  useEffect(() => {
    if (!isAdmin || id === '') return
    let cancelled = false
    setNsLoading(true)
    setNsFailure(null)
    void getNamespaceAcl(id)
      .then((acl) => {
        if (cancelled) return
        setNamespaceAcl(acl)
        nsForm.setFieldsValue({
          public_scope: acl.public_scope,
          manager_ids: acl.manager_ids,
          scope_ids: acl.scope_ids,
        })
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setNsFailure(failureOf(caught, 'v3.namespace.pages.acl.loadError', t))
        }
      })
      .finally(() => {
        if (!cancelled) setNsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, isAdmin, nsForm, reloadToken, t])

  useEffect(() => {
    if (!isAdmin || id === '') return
    let cancelled = false
    setDocsLoading(true)
    setDocsFailure(null)
    void listDocuments(id, { limit: 100 })
      .then((body) => {
        if (!cancelled) setDocuments(body.items)
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setDocsFailure(
            failureOf(caught, 'v3.namespace.pages.acl.loadDocumentsError', t),
          )
        }
      })
      .finally(() => {
        if (!cancelled) setDocsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, isAdmin, reloadToken, t])

  useEffect(() => {
    if (!isAdmin || tab !== 'document' || selectedDoc === '') {
      setDocAcl(null)
      setDocFailure(null)
      setDocLoading(false)
      return
    }
    let cancelled = false
    setDocAcl(null)
    setDocLoading(true)
    setDocFailure(null)
    setDocSaveError(null)
    void getDocumentAcl(selectedDoc)
      .then((acl) => {
        if (cancelled) return
        setDocAcl(acl)
        docForm.setFieldsValue({ bans: acl.bans })
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setDocFailure(failureOf(caught, 'v3.namespace.pages.acl.loadError', t))
        }
      })
      .finally(() => {
        if (!cancelled) setDocLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [docForm, isAdmin, reloadToken, selectedDoc, tab, t])

  const memberLabel = (member: MemberResponse): string =>
    member.name?.trim() || member.email || member.phone || t('v3.namespace.pages.acl.memberFallback', { id: member.id })
  const memberOptions = members.map((member) => ({
    value: member.id,
    label: memberLabel(member),
  }))
  const labelsById = new Map(memberOptions.map((option) => [option.value, option.label]))

  const changeTab = (key: string) => {
    const next = new URLSearchParams(searchParams)
    if (key === 'document') next.set('tab', 'document')
    else next.delete('tab')
    setSearchParams(next)
  }

  const changeDocument = (value: string) => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'document')
    next.set('doc', value)
    setSearchParams(next)
  }

  const saveNamespace = async (values: NamespaceAclForm) => {
    setNsSaving(true)
    setNsSaveError(null)
    try {
      const updated = await updateNamespaceAcl(id, {
        public_scope: values.public_scope,
        manager_ids: values.manager_ids ?? [],
        scope_ids: values.scope_ids ?? [],
      })
      setNamespaceAcl(updated)
      message.success(t('v3.namespace.pages.acl.saved'))
    } catch (caught) {
      setNsSaveError(
        t('v3.namespace.pages.acl.saveError', {
          reason: caught instanceof Error && caught.message !== '' ? caught.message : '',
        }),
      )
    } finally {
      setNsSaving(false)
    }
  }

  const saveDocument = async (values: DocumentAclForm) => {
    if (selectedDoc === '') return
    setDocSaving(true)
    setDocSaveError(null)
    try {
      const updated = await updateDocumentAcl(selectedDoc, {
        bans: values.bans ?? [],
      })
      setDocAcl(updated)
      message.success(t('v3.namespace.pages.acl.saved'))
    } catch (caught) {
      setDocSaveError(
        t('v3.namespace.pages.acl.saveError', {
          reason: caught instanceof Error && caught.message !== '' ? caught.message : '',
        }),
      )
    } finally {
      setDocSaving(false)
    }
  }

  if (!isAdmin) {
    return (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.acl.forbidden')}
        message={t('v3.namespace.pages.acl.forbidden')}
      />
    )
  }
  if (nsFailure !== null) {
    return nsFailure.kind === 'forbidden' ? (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.acl.forbidden')}
        message={t('v3.namespace.pages.acl.forbidden')}
      />
    ) : (
      <PageState
        kind="error"
        title={t('v3.namespace.pages.acl.errorTitle')}
        message={nsFailure.message ?? t('v3.namespace.pages.acl.errorTitle')}
        retryLabel={t('v3.namespace.pages.acl.retry')}
        onRetry={() => setReloadToken((value) => value + 1)}
      />
    )
  }

  const header = (
    <div className="v3-page-header">
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('v3.namespace.pages.acl.title')}
        </Typography.Title>
        <p className="v3-page-subtitle">{t('v3.namespace.pages.acl.subtitle')}</p>
      </div>
    </div>
  )

  const memberFailureView =
    membersFailure === null ? null : membersFailure.kind === 'forbidden' ? (
      <PageState
        kind="forbidden"
        title={t('v3.namespace.pages.acl.forbidden')}
        message={t('v3.namespace.pages.acl.forbidden')}
      />
    ) : (
      <PageState
        kind="error"
        title={t('v3.namespace.pages.acl.errorTitle')}
        message={membersFailure.message ?? t('v3.namespace.pages.acl.errorTitle')}
        retryLabel={t('v3.namespace.pages.acl.retry')}
        onRetry={() => setReloadToken((value) => value + 1)}
      />
    )

  const namespacePanel = (
    <Form<NamespaceAclForm>
      form={nsForm}
      layout="vertical"
      initialValues={{ public_scope: 'custom', manager_ids: [], scope_ids: [] }}
      onFinish={(values) => void saveNamespace(values)}
      style={{ maxWidth: 720 }}
    >
      <Form.Item
        name="public_scope"
        label={t('v3.namespace.pages.acl.scopeLabel')}
      >
        <Select
          aria-label={t('v3.namespace.pages.acl.scopeLabel')}
          options={[
            {
              value: 'company',
              label: t('v3.namespace.pages.acl.scopeCompany'),
            },
            {
              value: 'custom',
              label: t('v3.namespace.pages.acl.scopeCustom'),
            },
          ]}
        />
      </Form.Item>
      <Form.Item name="manager_ids" label={t('v3.namespace.pages.acl.managerLabel')}>
        <Select
          aria-label={t('v3.namespace.pages.acl.managerLabel')}
          mode="multiple"
          allowClear
          placeholder={t('v3.namespace.pages.acl.managerPlaceholder')}
          options={memberOptions}
        />
      </Form.Item>
      <Form.Item name="scope_ids" label={t('v3.namespace.pages.acl.viewerLabel')}>
        <Select
          aria-label={t('v3.namespace.pages.acl.viewerLabel')}
          mode="multiple"
          allowClear
          placeholder={t('v3.namespace.pages.acl.viewerPlaceholder')}
          options={memberOptions}
        />
      </Form.Item>
      {nsSaveError !== null && (
        <Alert
          type="error"
          showIcon
          message={nsSaveError}
          style={{ marginBottom: space.md }}
        />
      )}
      <Button type="primary" htmlType="submit" loading={nsSaving}>
        {nsSaving
          ? t('v3.namespace.pages.acl.saving')
          : t('v3.namespace.pages.acl.saveNamespace')}
      </Button>
    </Form>
  )

  let documentPanel: ReactNode
  if (docsLoading || docLoading) {
    documentPanel = <PageState kind="loading" />
  } else if (docsFailure !== null) {
    documentPanel =
      docsFailure.kind === 'forbidden' ? (
        <PageState
          kind="forbidden"
          title={t('v3.namespace.pages.acl.forbidden')}
          message={t('v3.namespace.pages.acl.forbidden')}
        />
      ) : (
        <PageState
          kind="error"
          title={t('v3.namespace.pages.acl.errorTitle')}
          message={docsFailure.message ?? t('v3.namespace.pages.acl.errorTitle')}
          retryLabel={t('v3.namespace.pages.acl.retry')}
          onRetry={() => setReloadToken((value) => value + 1)}
        />
      )
  } else if (documents.length === 0) {
    documentPanel = (
      <PageState kind="empty" title={t('v3.namespace.pages.acl.noDocuments')} />
    )
  } else if (docFailure !== null) {
    documentPanel =
      docFailure.kind === 'forbidden' ? (
        <PageState
          kind="forbidden"
          title={t('v3.namespace.pages.acl.forbidden')}
          message={t('v3.namespace.pages.acl.forbidden')}
        />
      ) : (
        <PageState
          kind="error"
          title={t('v3.namespace.pages.acl.errorTitle')}
          message={docFailure.message ?? t('v3.namespace.pages.acl.errorTitle')}
          retryLabel={t('v3.namespace.pages.acl.retry')}
          onRetry={() => setReloadToken((value) => value + 1)}
        />
      )
  } else if (docAcl === null) {
    documentPanel = <PageState kind="loading" />
  } else {
    const allows = docAcl.allows.map((memberId) => labelsById.get(memberId) ?? memberId)
    documentPanel = (
      <Space direction="vertical" size={space.md} style={{ width: '100%', maxWidth: 720 }}>
        <Space direction="vertical" size={2} style={{ width: '100%' }}>
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.acl.documentLabel')}
          </Typography.Text>
          <Select
            aria-label={t('v3.namespace.pages.acl.documentLabel')}
            style={{ width: '100%' }}
            value={selectedDoc}
            placeholder={t('v3.namespace.pages.acl.documentPlaceholder')}
            options={documents.map((document) => ({
              value: document.id,
              label: document.title.trim() === '' ? document.id : document.title,
            }))}
            onChange={changeDocument}
            showSearch
            optionFilterProp="label"
          />
        </Space>
        <Typography.Text type="secondary">
          {t('v3.namespace.pages.acl.scopeReadonly', { scope: docAcl.scope })}
        </Typography.Text>
        <Typography.Text type="secondary">
          {allows.length === 0
            ? t('v3.namespace.pages.acl.noAllows')
            : t('v3.namespace.pages.acl.allowsHint', { ids: allows.join(', ') })}
        </Typography.Text>
        <Form<DocumentAclForm>
          form={docForm}
          layout="vertical"
          initialValues={{ bans: [] }}
          onFinish={(values) => void saveDocument(values)}
        >
          <Form.Item name="bans" label={t('v3.namespace.pages.acl.bansLabel')}>
            <Select
              aria-label={t('v3.namespace.pages.acl.bansLabel')}
              mode="multiple"
              allowClear
              placeholder={t('v3.namespace.pages.acl.bansPlaceholder')}
              options={memberOptions}
            />
          </Form.Item>
          {docSaveError !== null && (
            <Alert
              type="error"
              showIcon
              message={docSaveError}
              style={{ marginBottom: space.md }}
            />
          )}
          <Button htmlType="submit" loading={docSaving}>
            {docSaving
              ? t('v3.namespace.pages.acl.saving')
              : t('v3.namespace.pages.acl.saveDocument')}
          </Button>
        </Form>
      </Space>
    )
  }

  return (
    <div className="v3-page">
      {header}
      {nsLoading || membersLoading ? (
        <PageState kind="loading" />
      ) : memberFailureView !== null ? (
        memberFailureView
      ) : (
        <Card>
          <Tabs
            activeKey={tab}
            onChange={changeTab}
            items={[
              {
                key: 'namespace',
                label: t('v3.namespace.pages.acl.tabNamespace'),
                children: namespacePanel,
              },
              {
                key: 'document',
                label: t('v3.namespace.pages.acl.tabDocument'),
                children: documentPanel,
              },
            ]}
          />
          {namespaceAcl === null && tab === 'namespace' && (
            <PageState kind="loading" />
          )}
        </Card>
      )}
    </div>
  )
}
