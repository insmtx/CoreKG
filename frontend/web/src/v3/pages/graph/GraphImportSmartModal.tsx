import type { ReactNode } from 'react'
import type {
  GraphImportBulkResponse,
  GraphImportPreviewItem,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { SmartImportModal } from '../../components/SmartImportModal'
import {
  bulkImportGraph,
  previewGraphImport,
  previewGraphImportFile,
} from '@/api/v3/domains/graph'

export function GraphImportSmartModal(props: {
  graphId: string
  onClose: () => void
  onImported: (nodeIds: string[]) => void | Promise<void>
}): ReactNode {
  const { graphId, onClose, onImported } = props
  const { t } = useTranslation('pages')

  const reasonText = (reason: string): string => {
    switch (reason) {
      case 'graph_import_field_invalid':
        return t('v3.namespace.pages.graph.detail.smartImportReasonFieldInvalid')
      case 'graph_class_not_found':
        return t('v3.namespace.pages.graph.detail.smartImportReasonClassNotFound')
      case 'graph_relation_not_found':
        return t('v3.namespace.pages.graph.detail.smartImportReasonRelationNotFound')
      case 'graph_relation_class_mismatch':
        return t('v3.namespace.pages.graph.detail.smartImportReasonRelationClassMismatch')
      case 'graph_self_relation':
        return t('v3.namespace.pages.graph.detail.smartImportReasonSelfRelation')
      case 'graph_relation_exists':
        return t('v3.namespace.pages.graph.detail.smartImportReasonRelationExists')
      default:
        return reason
    }
  }

  return (
    <SmartImportModal<GraphImportPreviewItem, GraphImportBulkResponse>
      title={t('v3.namespace.pages.graph.detail.smartImportTitle')}
      hint={t('v3.namespace.pages.graph.detail.smartImportHint')}
      placeholder={t('v3.namespace.pages.graph.detail.smartImportTextPlaceholder')}
      columns={[
        {
          title: t('v3.namespace.pages.graph.detail.smartImportColumnSubject'),
          render: (row) => row.subject,
        },
        {
          title: t('v3.namespace.pages.graph.detail.smartImportColumnSubjectClass'),
          render: (row) => row.subject_class,
        },
        {
          title: t('v3.namespace.pages.graph.detail.smartImportColumnRelation'),
          render: (row) => row.relation,
        },
        {
          title: t('v3.namespace.pages.graph.detail.smartImportColumnObject'),
          render: (row) => row.object,
        },
        {
          title: t('v3.namespace.pages.graph.detail.smartImportColumnObjectClass'),
          render: (row) => row.object_class,
        },
      ]}
      reasonText={reasonText}
      previewText={(text) => previewGraphImport(graphId, text)}
      previewFile={(file) => previewGraphImportFile(graphId, file)}
      bulkCreate={(items) =>
        bulkImportGraph(
          graphId,
          items.map((row) => ({
            subject: row.subject,
            subject_class: row.subject_class,
            relation: row.relation,
            object: row.object,
            object_class: row.object_class,
          })),
        )
      }
      successMessage={(count) =>
        t('v3.namespace.pages.graph.detail.smartImportImported', { count })
      }
      onClose={onClose}
      onImported={(result) => onImported(result.node_ids)}
    />
  )
}
