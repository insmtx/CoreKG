import { FC } from 'react'
import { useBoolean, useRequest } from 'ahooks'
import { useTranslation } from 'react-i18next'
import { cn } from '@/utils'
import { getFileInfo, getKnowledgeBaseDetail } from '@/api/knowledge'
import { SessionInfo } from '..'
import ArrowRight from './images/arrow-right.svg?react'
import Close from './images/close.svg?react'

export const GraphUpdateMessage: FC<
  Pick<SessionInfo, 'sessionStatus' | 'sessionConfig'>
> = (props) => {
  const { sessionStatus, sessionConfig } = props
  const { t: tC } = useTranslation('common')
  const [open, { toggle }] = useBoolean(true)
  const firstFileId = sessionConfig?.graphKnowledgeBase?.[0]?.id as
    | number
    | undefined
  const showMessage =
    open &&
    (sessionStatus === 'creating' || sessionStatus === 'created') &&
    firstFileId

  const { loading, data } = useRequest(
    async () => {
      const {
        Forest: { ID },
      } = await getFileInfo({ file_id: firstFileId! })
      const {
        data: { graph_status },
        graph_info: { ID: graph_id },
      } = await getKnowledgeBaseDetail({ id: ID })
      return {
        graph_id,
        graph_status,
      }
    },
    {
      ready: Boolean(showMessage),
      refreshDeps: [firstFileId],
    },
  )

  if (loading || !showMessage || !data || data.graph_status !== 'updatable') {
    return null
  }
  return (
    <div
      className={cn(
        'p-2 mt-4 mx-8 flex items-center gap-1',
        'rounded-[6px] bg-[color-mix(in_srgb,var(--color-text-tertiary)_10%,transparent)] ',
      )}
    >
      提示：检测到文档更新，图谱可能失效。为了确保使用最新的知识结构，建议更新图谱。
      <Link
        to={`/graph/edit?graphId=${data?.graph_id}`}
        target='_blank'
        className='flex items-center gap-1 text-[var(--color-primary)]'
      >
        立即更新
        <ArrowRight />
      </Link>
      <button
        type='button'
        aria-label={tC('button.close')}
        onClick={toggle}
        className='ml-auto cursor-pointer border-0 bg-transparent p-0'
      >
        <Close />
      </button>
    </div>
  )
}
