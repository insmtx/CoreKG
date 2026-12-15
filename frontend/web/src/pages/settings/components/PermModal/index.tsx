import { FC } from 'react'
import { Modal, ModalProps } from 'antd'
import { useBoolean, useRequest } from 'ahooks'
import { useTranslation } from 'react-i18next'
import { getForestPermSet, ForestPermItem } from '@/api/perm'
import { Forest } from './Forest'

export type PermModal = {
  /** 有uin会自动获取权限内容 */
  uin?: number
  onSubmit: (val: { forestPs: ForestPermItem[] }) => any
  close: () => void
} & Pick<ModalProps, 'open' | 'okText' | 'title'>
export const PermModal: FC<PermModal> = (props) => {
  const { t } = useTranslation('pages')
  const {
    uin,
    onSubmit,
    close,
    open,
    title = t('settings.setMemberPermissionScope'),
    ...rest
  } = props
  const forestPerm = useRequest(
    async () => {
      if (!open) return undefined
      const { perm_set } = await getForestPermSet({ uin })
      return (perm_set ?? []).map((item) => {
        if (item.forest.public_scope !== 'company') return item
        return { ...item, use_perm: true }
      })
    },
    { refreshDeps: [uin, open] },
  )
  const [submitLoading, { toggle }] = useBoolean(false)

  return (
    <Modal
      open={open}
      title={title}
      {...rest}
      onCancel={close}
      okButtonProps={{
        loading: submitLoading,
        disabled: !forestPerm.data,
      }}
      onOk={async () => {
        if (!forestPerm.data) {
          return
        }
        toggle()
        try {
          await onSubmit({ forestPs: forestPerm.data })
          close()
        } finally {
          toggle()
        }
      }}
      width={'80vw'}
      className='top-[5vh]'
      maskClosable={false}
      keyboard={false}
    >
      <div className='w-full max-h-[70vh] overflow-auto'>
        <Forest value={forestPerm.data} onChange={forestPerm.mutate} />
      </div>
    </Modal>
  )
}
