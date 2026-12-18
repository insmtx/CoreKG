import { useState, useEffect } from 'react'
import { Drawer, Tag, message, Spin } from 'antd'
import { CloseOutlined, PlusOutlined, LoadingOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { getResourcePerm, setResourcePerm } from '@/api/knowledge'
import useUserData from '@/hooks/data/useUserData'
import useLocalStore from '@/stores/local'
import scrollStyles from '@/styles/scroll/styles.module.scss'
import AddMembersModal from './AddMembersModal'
import styles from './PermissionSidebar.module.scss'

// 自定义加载图标
const LoadingIcon = (
  <LoadingOutlined
    spin
    style={{
      fontSize: '16px',
      color: 'var(--color-primary)',
    }}
  />
)

interface FilePermissionSidebarProps {
  open: boolean
  onClose: () => void
  fileId: number
}

export default function FilePermissionSidebar({
  open,
  onClose,
  fileId,
}: FilePermissionSidebarProps) {
  const { t } = useTranslation(['pages', 'messages', 'common'])
  const { userList, loading: userLoading, loadUserList } = useUserData()
  const { userInfo } = useLocalStore()

  const [banList, setBanList] = useState<number[]>([])
  const [loading, setLoading] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [showAddModal, setShowAddModal] = useState(false)

  // 获取文件权限数据
  const fetchPermission = async () => {
    if (!fileId) return
    setFetching(true)
    try {
      const res = await getResourcePerm({
        resource_id: fileId,
        resource_type: 'forest_file',
      })
      setBanList(res.access_result?.BanList || [])
    } catch (error) {
      console.log('获取文件权限失败:', error)
    } finally {
      setFetching(false)
    }
  }

  useEffect(() => {
    if (open) {
      loadUserList()
      fetchPermission()
    } else {
      setBanList([])
    }
  }, [open, fileId])

  // 保存权限更改
  const handleSave = async () => {
    setLoading(true)
    try {
      await setResourcePerm({
        resource_id: fileId,
        resource_type: 'forest_file',
        perm_option: {
          ban_list: banList,
        },
      })
      message.success('保存成功')
      onClose()
    } catch (error) {
      console.log('设置文件权限失败:', error)
    } finally {
      setLoading(false)
    }
  }

  // 获取用户信息
  const getUserName = (uin: number) => {
    const user = userList.find((u) => u.value === uin)
    return user ? user.label : `用户${uin}`
  }

  // 渲染用户标签
  const renderUserTag = (uin: number) => {
    return (
      <Tag
        key={uin}
        closable
        onClose={() => setBanList((prev) => prev.filter((id) => id !== uin))}
        className='mb-1'
        style={{
          backgroundColor: 'var(--color-bg-page)',
          border: '1px solid var(--color-border)',
          borderRadius: '4px',
          color: 'var(--color-text-primary)',
          fontSize: '12px',
          fontWeight: 400,
          lineHeight: '20px',
          padding: '2px 8px',
          margin: '0',
        }}
      >
        {getUserName(uin)}
      </Tag>
    )
  }

  return (
    <>
      <Drawer
        title={null}
        placement='right'
        onClose={onClose}
        open={open}
        width={400}
        styles={{
          body: { padding: 0 },
          header: { display: 'none' },
        }}
      >
        <div className={`h-full flex flex-col ${styles.permissionSidebar}`}>
          {/* 头部 */}
          <div className='flex items-center justify-between p-4 pb-0 border-b border-[var(--color-border)]'>
            <div className='flex-1'>
              <h3 className='text-sm font-medium text-[var(--color-text-primary)] mb-3'>
                权限管理
              </h3>
              <div className='relative'>
                <div className='absolute top-0 left-0 h-[2px] bg-[var(--color-primary)] w-15'></div>
              </div>
            </div>
            <button
              type='button'
              aria-label='关闭'
              onClick={onClose}
              className='text-[var(--color-text-secondary)] p-[3px] cursor-pointer hover:bg-[var(--color-bg-page)] transition-colors'
            >
              <CloseOutlined className='text-base' />
            </button>
          </div>

          {/* 内容区域 */}
          <div
            className={`flex-1 p-4 space-y-6 overflow-y-auto ${scrollStyles.scroll}`}
          >
            <div>
              <div className='flex items-center justify-between mb-3'>
                <label className='text-base font-medium text-[var(--color-text-primary)]'>
                  不可查看
                </label>
                <button
                  className='flex items-center gap-1 text-[var(--color-primary)] text-base font-medium rounded px-[2px] cursor-pointer'
                  onClick={() => setShowAddModal(true)}
                >
                  <PlusOutlined />
                  添加
                </button>
              </div>
              <div
                className={`bg-[var(--color-bg-page)] border border-[var(--color-border)] rounded-lg p-1 pr-[6px] min-h-[100px] max-h-[200px] overflow-y-auto ${scrollStyles.scroll}`}
              >
                {fetching || userLoading ? (
                  <div className='flex items-center justify-center h-20'>
                    <Spin indicator={LoadingIcon} />
                  </div>
                ) : (
                  <div className='flex flex-wrap gap-1'>
                    {banList.map((uin) => renderUserTag(uin))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 底部按钮 */}
          <div className='flex gap-[6px] justify-end items-center px-5 py-2.5 border-t border-[var(--color-border)]'>
            <button
              className='px-6 py-2 bg-[var(--color-bg-page)] text-[var(--color-text-primary)] rounded-md text-sm cursor-pointer font-medium hover:bg-[var(--color-bg-page)] disabled:cursor-not-allowed'
              onClick={onClose}
              disabled={loading}
            >
              取消
            </button>
            <button
              className={`px-6 py-2 rounded-md text-sm font-medium flex items-center cursor-pointer gap-2 ${
                loading
                  ? 'bg-[var(--color-primary)] text-[var(--color-bg-surface)] opacity-50 cursor-not-allowed'
                  : 'bg-[var(--color-primary)] text-[var(--color-bg-surface)] hover:bg-[var(--color-primary)]'
              }`}
              onClick={handleSave}
              disabled={loading || fetching}
            >
              {loading ? <Spin size='small' /> : null}
              确定
            </button>
          </div>
        </div>
      </Drawer>

      <AddMembersModal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        onConfirm={(ids) => {
          setBanList(ids)
          setShowAddModal(false)
        }}
        initialSelectedIds={banList}
        lockedIds={[]}
        disabledIds={userInfo.uinId ? [Number(userInfo.uinId)] : []}
        minSelected={0}
      />
    </>
  )
}
