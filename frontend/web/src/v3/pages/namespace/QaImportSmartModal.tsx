import type { ReactNode } from 'react'
import type { QaPairSmartImportPreviewItem } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { SmartImportModal } from '../../components/SmartImportModal'
import {
  bulkCreateQaPairs,
  previewQaImport,
  previewQaImportFile,
} from '@/api/v3/domains/qa'

export function QaImportSmartModal(props: {
  namespaceId: string
  onClose: () => void
  onImported: () => void
}): ReactNode {
  const { namespaceId, onClose, onImported } = props
  const { t } = useTranslation('pages')

  const reasonText = (reason: string): string => {
    switch (reason) {
      case 'question_required':
        return t('v3.namespace.pages.qa.smartImportReasonQuestionRequired')
      case 'question_too_long':
        return t('v3.namespace.pages.qa.smartImportReasonQuestionTooLong')
      case 'answer_required':
        return t('v3.namespace.pages.qa.smartImportReasonAnswerRequired')
      case 'answer_too_long':
        return t('v3.namespace.pages.qa.smartImportReasonAnswerTooLong')
      default:
        return reason
    }
  }

  return (
    <SmartImportModal<QaPairSmartImportPreviewItem>
      title={t('v3.namespace.pages.qa.smartImportTitle')}
      hint={t('v3.namespace.pages.qa.smartImportHint')}
      placeholder={t('v3.namespace.pages.qa.smartImportTextPlaceholder')}
      columns={[
        {
          title: t('v3.namespace.pages.qa.smartImportColumnQuestion'),
          render: (row) => row.question,
        },
        {
          title: t('v3.namespace.pages.qa.smartImportColumnAnswer'),
          render: (row) => row.answer,
        },
      ]}
      reasonText={reasonText}
      previewText={(text) => previewQaImport({ namespace_id: namespaceId, text })}
      previewFile={(file) => previewQaImportFile(namespaceId, file)}
      bulkCreate={(items) =>
        bulkCreateQaPairs({
          namespace_id: namespaceId,
          items: items.map((row) => ({ question: row.question, answer: row.answer })),
        })
      }
      successMessage={(count) => t('v3.namespace.pages.qa.smartImportImported', { count })}
      onClose={onClose}
      onImported={() => onImported()}
    />
  )
}
