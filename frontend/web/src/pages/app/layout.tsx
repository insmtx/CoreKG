import { useEffect } from 'react'
import useLocalStore from '@/stores/local'
import { useNamespaceStore } from '@/v3/namespace/store'
import { V3Shell } from '@/v3/shell/V3Shell'

export default function AppLayout() {
  const token = useLocalStore((state) => state.token)
  const loaded = useNamespaceStore((state) => state.loaded)
  const load = useNamespaceStore((state) => state.load)

  useEffect(() => {
    if (token && !loaded) void load()
  }, [token, loaded, load])

  return <V3Shell />
}
