import { create } from 'zustand'
import type { NamespacePluginResponse } from '@corekg/contracts'
import {
  listNamespacePlugins,
  updateNamespacePlugin,
} from '@/api/v3/domains/plugins'

export interface NamespacePluginEntryState {
  items: NamespacePluginResponse[]
  loading: boolean
  loaded: boolean
  error: string | null
  saving: Record<string, boolean>
  configSaving: Record<string, boolean>
  rowErrors: Record<string, string>
}

interface NamespacePluginsState {
  entries: Record<string, NamespacePluginEntryState | undefined>
  load: (namespaceId: string) => Promise<void>
  reload: (namespaceId: string) => Promise<void>
  toggle: (namespaceId: string, key: string, enabled: boolean) => Promise<boolean>
  saveConfig: (
    namespaceId: string,
    key: string,
    config: Record<string, unknown>,
  ) => Promise<boolean>
}

const pending = new Map<string, Promise<void>>()

function emptyEntry(): NamespacePluginEntryState {
  return {
    items: [],
    loading: false,
    loaded: false,
    error: null,
    saving: {},
    configSaving: {},
    rowErrors: {},
  }
}

function errorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

export const useNamespacePluginsStore = create<NamespacePluginsState>()((set, get) => ({
  entries: {},
  load: (namespaceId) => {
    const existing = get().entries[namespaceId]
    if (existing?.loaded === true) return Promise.resolve()
    const inFlight = pending.get(namespaceId)
    if (inFlight !== undefined) return inFlight
    set((state) => ({
      entries: {
        ...state.entries,
        [namespaceId]: {
          ...(state.entries[namespaceId] ?? emptyEntry()),
          loading: true,
          error: null,
        },
      },
    }))
    const request = listNamespacePlugins(namespaceId)
      .then((body) => {
        set((state) => ({
          entries: {
            ...state.entries,
            [namespaceId]: {
              ...(state.entries[namespaceId] ?? emptyEntry()),
              items: body.items,
              loading: false,
              loaded: true,
              error: null,
            },
          },
        }))
      })
      .catch((caught: unknown) => {
        set((state) => ({
          entries: {
            ...state.entries,
            [namespaceId]: {
              ...(state.entries[namespaceId] ?? emptyEntry()),
              loading: false,
              loaded: true,
              error: errorMessage(caught, '加载插件失败'),
            },
          },
        }))
      })
      .finally(() => {
        pending.delete(namespaceId)
      })
    pending.set(namespaceId, request)
    return request
  },
  reload: (namespaceId) => {
    set((state) => ({
      entries: {
        ...state.entries,
        [namespaceId]: {
          ...(state.entries[namespaceId] ?? emptyEntry()),
          loaded: false,
          error: null,
        },
      },
    }))
    return get().load(namespaceId)
  },
  toggle: async (namespaceId, key, enabled) => {
    set((state) => {
      const entry = state.entries[namespaceId] ?? emptyEntry()
      const rowErrors = { ...entry.rowErrors }
      delete rowErrors[key]
      return {
        entries: {
          ...state.entries,
          [namespaceId]: {
            ...entry,
            saving: { ...entry.saving, [key]: true },
            configSaving: { ...entry.configSaving, [key]: false },
            rowErrors,
          },
        },
      }
    })
    try {
      const updated = await updateNamespacePlugin(namespaceId, key, { enabled })
      set((state) => {
        const entry = state.entries[namespaceId] ?? emptyEntry()
        return {
          entries: {
            ...state.entries,
            [namespaceId]: {
              ...entry,
              items: entry.items.map((item) => (item.key === updated.key ? updated : item)),
              saving: { ...entry.saving, [key]: false },
            },
          },
        }
      })
      return true
    } catch (caught) {
      const message = errorMessage(caught, '更新插件失败')
      set((state) => {
        const entry = state.entries[namespaceId] ?? emptyEntry()
        return {
          entries: {
            ...state.entries,
            [namespaceId]: {
              ...entry,
              saving: { ...entry.saving, [key]: false },
              rowErrors: { ...entry.rowErrors, [key]: message },
            },
          },
        }
      })
      return false
    }
  },
  saveConfig: async (namespaceId, key, config) => {
    set((state) => {
      const entry = state.entries[namespaceId] ?? emptyEntry()
      const rowErrors = { ...entry.rowErrors }
      delete rowErrors[key]
      return {
        entries: {
          ...state.entries,
          [namespaceId]: {
            ...entry,
            configSaving: { ...entry.configSaving, [key]: true },
            rowErrors,
          },
        },
      }
    })
    try {
      const updated = await updateNamespacePlugin(namespaceId, key, { config })
      set((state) => {
        const entry = state.entries[namespaceId] ?? emptyEntry()
        return {
          entries: {
            ...state.entries,
            [namespaceId]: {
              ...entry,
              items: entry.items.map((item) => (item.key === updated.key ? updated : item)),
              configSaving: { ...entry.configSaving, [key]: false },
            },
          },
        }
      })
      return true
    } catch (caught) {
      const message = errorMessage(caught, '保存插件配置失败')
      set((state) => {
        const entry = state.entries[namespaceId] ?? emptyEntry()
        return {
          entries: {
            ...state.entries,
            [namespaceId]: {
              ...entry,
              configSaving: { ...entry.configSaving, [key]: false },
              rowErrors: { ...entry.rowErrors, [key]: message },
            },
          },
        }
      })
      return false
    }
  },
}))

export function useNamespacePlugin(
  namespaceId: string,
  key: string,
): NamespacePluginResponse | undefined {
  return useNamespacePluginsStore((state) =>
    state.entries[namespaceId]?.items.find((item) => item.key === key),
  )
}

export function isPluginEnabled(
  items: readonly NamespacePluginResponse[],
  key: string,
): boolean {
  return items.some((item) => item.key === key && item.enabled)
}
