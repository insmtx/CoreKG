import type { ReactNode } from 'react'
import type { TagImportPreviewItem } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { SmartImportModal } from '../../components/SmartImportModal'
import {
  bulkCreateTags,
  previewTagImport,
  previewTagImportFile,
} from '@/api/v3/domains/tags'

export function TagsImportModal(props: {
  namespaceId: string
  onClose: () => void
  onImported: () => void
}): ReactNode {
  const { namespaceId, onClose, onImported } = props
  const { t } = useTranslation('pages')

  const reasonText = (reason: string): string => {
    switch (reason) {
      case 'tag_name_invalid':
        return t('v3.namespace.pages.tags.importReasonNameInvalid')
      case 'tag_name_exists':
        return t('v3.namespace.pages.tags.importReasonNameExists')
      default:
        return reason
    }
  }

  return (
    <SmartImportModal<TagImportPreviewItem>
      title={t('v3.namespace.pages.tags.importTitle')}
      hint={t('v3.namespace.pages.tags.importHint')}
      placeholder={t('v3.namespace.pages.tags.importTextPlaceholder')}
      columns={[
        {
          title: t('v3.namespace.pages.tags.importColumnGroup'),
          render: (row) => row.group,
        },
        {
          title: t('v3.namespace.pages.tags.importColumnTag'),
          render: (row) => row.name,
        },
      ]}
      reasonText={reasonText}
      previewText={(text) => previewTagImport({ namespace_id: namespaceId, text })}
      previewFile={(file) => previewTagImportFile(namespaceId, file)}
      bulkCreate={(items) =>
        bulkCreateTags({
          namespace_id: namespaceId,
          items: items.map((row) => ({ group: row.group, name: row.name })),
        })
      }
      successMessage={(count) => t('v3.namespace.pages.tags.imported', { count })}
      onClose={onClose}
      onImported={() => onImported()}
    />
  )
}
