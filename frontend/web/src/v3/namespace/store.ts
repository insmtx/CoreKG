import { create } from 'zustand'
import type { NamespaceResponse } from '@corekg/contracts'
import { rest } from '@/api/v3/client'

const CURRENT_KEY = 'corekg.current_namespace'

function readCurrent(): string | null {
  try {
    return localStorage.getItem(CURRENT_KEY)
  } catch {
    return null
  }
}

function writeCurrent(id: string | null): void {
  try {
    if (id === null) {
      localStorage.removeItem(CURRENT_KEY)
    } else {
      localStorage.setItem(CURRENT_KEY, id)
    }
  } catch {
    // Storage may be unavailable; keep the selection in memory.
  }
}

interface NamespaceState {
  namespaces: NamespaceResponse[]
  currentId: string | null
  loaded: boolean
  loading: boolean
  load: () => Promise<void>
  setCurrent: (id: string | null) => void
  setNamespaces: (items: NamespaceResponse[]) => void
  upsert: (namespace: NamespaceResponse) => void
  remove: (id: string) => void
}

let pending: Promise<void> | undefined

export const useNamespaceStore = create<NamespaceState>()((set, get) => ({
  namespaces: [],
  currentId: readCurrent(),
  loaded: false,
  loading: false,
  load: () => {
    if (get().loaded) return Promise.resolve()
    if (pending !== undefined) return pending
    set({ loading: true })
    pending = rest<{ items: NamespaceResponse[] }>('GET', '/v3/namespaces')
      .then((body) => {
        const items = body.items
        const currentId = get().currentId
        const nextCurrent =
          currentId !== null && items.some((item) => item.id === currentId)
            ? currentId
            : (items[0]?.id ?? null)
        if (nextCurrent !== currentId) writeCurrent(nextCurrent)
        set({ namespaces: items, currentId: nextCurrent, loaded: true, loading: false })
      })
      .catch(() => {
        set({ loaded: true, loading: false })
      })
      .finally(() => {
        pending = undefined
      })
    return pending
  },
  setCurrent: (id) => {
    writeCurrent(id)
    set({ currentId: id })
  },
  setNamespaces: (items) => {
    set((state) => {
      const currentId =
        state.currentId !== null && items.some((item) => item.id === state.currentId)
          ? state.currentId
          : (items[0]?.id ?? null)
      if (currentId !== state.currentId) writeCurrent(currentId)
      return { namespaces: items, currentId, loaded: true }
    })
  },
  upsert: (namespace) => {
    set((state) => {
      const exists = state.namespaces.some((item) => item.id === namespace.id)
      return {
        namespaces: exists
          ? state.namespaces.map((item) => (item.id === namespace.id ? namespace : item))
          : [...state.namespaces, namespace],
      }
    })
  },
  remove: (id) => {
    set((state) => {
      const namespaces = state.namespaces.filter((item) => item.id !== id)
      const currentId =
        state.currentId === id ? (namespaces[0]?.id ?? null) : state.currentId
      if (currentId !== state.currentId) writeCurrent(currentId)
      return { namespaces, currentId }
    })
  },
}))

/** Current namespace context used by legacy namespace-scoped commands. */
export function currentNamespaceId(): string | undefined {
  return useNamespaceStore.getState().currentId ?? undefined
}

export function currentNamespace(): NamespaceResponse | undefined {
  const state = useNamespaceStore.getState()
  return state.namespaces.find((item) => item.id === state.currentId)
}
