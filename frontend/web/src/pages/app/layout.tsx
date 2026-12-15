import { useEffect } from 'react'
import { Layout } from '@/components/Layout/Layout'
import useLocalStore from '@/stores/local'
import { useNamespaceStore } from '@/v3/namespace/store'
import Sidebar from './components/Sidebar'

export default function AppLayout() {
  const token = useLocalStore((state) => state.token)
  const loaded = useNamespaceStore((state) => state.loaded)
  const load = useNamespaceStore((state) => state.load)

  useEffect(() => {
    if (token && !loaded) void load()
  }, [token, loaded, load])

  return (
    <Layout>
      <Sidebar />
    </Layout>
  )
}
