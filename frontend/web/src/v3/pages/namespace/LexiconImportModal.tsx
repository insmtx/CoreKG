import type { ReactNode } from 'react'
import type {
  LexiconImportPreviewItem,
  LexiconTermImportPreviewItem,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { SmartImportModal } from '../../components/SmartImportModal'
import type { LexiconKind } from '@/api/v3/domains/lexicon'
import {
  bulkCreateLexicon,
  previewLexiconImport,
  previewLexiconImportFile,
} from '@/api/v3/domains/lexicon'

type ImportRow = LexiconImportPreviewItem | LexiconTermImportPreviewItem

export function LexiconImportModal(props: {
  kind: LexiconKind
  namespaceId: string
  onClose: () => void
  onImported: () => void
}): ReactNode {
  const { kind, namespaceId, onClose, onImported } = props
  const { t } = useTranslation('pages')

  const title =
    kind === 'synonyms'
      ? t('v3.namespace.pages.lexicon.importTitle')
      : t('v3.namespace.pages.lexicon.termImportTitle')
  const hint =
    kind === 'synonyms'
      ? t('v3.namespace.pages.lexicon.importHint')
      : t('v3.namespace.pages.lexicon.termImportHint')
  const placeholder =
    kind === 'synonyms'
      ? t('v3.namespace.pages.lexicon.importTextPlaceholder')
      : t('v3.namespace.pages.lexicon.termImportTextPlaceholder')

  const columns =
    kind === 'synonyms'
      ? [
          {
            title: t('v3.namespace.pages.lexicon.columnWord'),
            render: (row: ImportRow) => row.word,
          },
          {
            title: t('v3.namespace.pages.lexicon.columnChildren'),
            render: (row: ImportRow) =>
              'child_words' in row ? row.child_words.join('、') : '',
          },
        ]
      : [
          {
            title: t('v3.namespace.pages.lexicon.columnWord'),
            render: (row: ImportRow) => row.word,
          },
          {
            title: t('v3.namespace.pages.lexicon.columnDescription'),
            render: (row: ImportRow) =>
              'description' in row ? row.description : '',
          },
        ]

  const reasonText = (reason: string): string => {
    switch (reason) {
      case 'lexicon_word_invalid':
        return t('v3.namespace.pages.lexicon.importReasonWordInvalid')
      case 'lexicon_child_equals_parent':
        return t('v3.namespace.pages.lexicon.importReasonChildEqualsParent')
      case 'lexicon_children_too_many':
        return t('v3.namespace.pages.lexicon.importReasonChildrenTooMany')
      case 'lexicon_description_invalid':
        return t('v3.namespace.pages.lexicon.importReasonDescriptionInvalid')
      case 'lexicon_word_exists':
        return t('v3.namespace.pages.lexicon.importReasonWordExists')
      default:
        return reason
    }
  }

  return (
    <SmartImportModal<ImportRow>
      title={title}
      hint={hint}
      placeholder={placeholder}
      columns={columns}
      reasonText={reasonText}
      previewText={(text) =>
        kind === 'synonyms'
          ? previewLexiconImport('synonyms', { namespace_id: namespaceId, text })
          : previewLexiconImport('terms', { namespace_id: namespaceId, text })
      }
      previewFile={(file) =>
        kind === 'synonyms'
          ? previewLexiconImportFile('synonyms', namespaceId, file)
          : previewLexiconImportFile('terms', namespaceId, file)
      }
      bulkCreate={(items) =>
        kind === 'synonyms'
          ? bulkCreateLexicon('synonyms', {
              namespace_id: namespaceId,
              items: items.map((row) => ({
                word: row.word,
                child_words: 'child_words' in row ? row.child_words : [],
              })),
            })
          : bulkCreateLexicon('terms', {
              namespace_id: namespaceId,
              items: items.map((row) => ({
                word: row.word,
                description: 'description' in row ? row.description : '',
              })),
            })
      }
      successMessage={(count) => t('v3.namespace.pages.lexicon.imported', { count })}
      onClose={onClose}
      onImported={() => onImported()}
    />
  )
}
