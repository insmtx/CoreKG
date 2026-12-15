import { useEffect, type ReactNode } from 'react'
import { PageState } from './components/PageState'
import { useNamespaceStore } from './namespace/store'
import useLocalStore from '@/stores/local'

/** 标签与词表管理只允许当前命名空间的管理员进入。 */
export function NamespaceAdminGuard({ children }: { children: ReactNode }) {
  const token = useLocalStore((state) => state.token)
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentId = useNamespaceStore((state) => state.currentId)
  const loaded = useNamespaceStore((state) => state.loaded)
  const load = useNamespaceStore((state) => state.load)
  const namespace = namespaces.find((item) => item.id === currentId)
  const isAdmin = namespace?.is_admin === true

  useEffect(() => {
    if (token && !loaded && namespaces.length === 0) void load()
  }, [token, loaded, namespaces.length, load])

  if (!isAdmin) {
    if (!loaded && namespaces.length === 0) return <PageState kind="loading" />
    return (
      <PageState
        kind="forbidden"
        message="仅当前命名空间的管理员可以管理标签与词表"
      />
    )
  }
  return <>{children}</>
}
