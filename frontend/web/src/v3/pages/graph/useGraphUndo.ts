import { useCallback, useEffect, useState } from 'react'

/**
 * One reversible canvas edit: explicit before/after snapshots captured as
 * reverse API calls. Governance actions (deprecate, publish/review, merge,
 * ontology upgrades, imports, bulk, knowledge revisions) never enter the stack.
 */
export interface GraphUndoEntry {
  label: string
  undo: () => Promise<void>
  redo: () => Promise<void>
}

const MAX_DEPTH = 50

// shortcut: delete-undo recreates objects with NEW public_ids, but entries
// recorded earlier still reference the old id and can fail after a recreate;
// upgrade to id remapping across stack entries if delete-undo gets heavy use.

/** Session-only undo/redo for ordinary canvas edits; cleared on graph switch. */
export function useGraphUndo(
  graphId: string,
  callbacks: {
    onError: (error: unknown) => void
    onApplied: () => Promise<void> | void
  },
) {
  const [undoStack, setUndoStack] = useState<GraphUndoEntry[]>([])
  const [redoStack, setRedoStack] = useState<GraphUndoEntry[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setUndoStack([])
    setRedoStack([])
  }, [graphId])

  const push = useCallback((entry: GraphUndoEntry) => {
    setUndoStack((current) => [...current, entry].slice(-MAX_DEPTH))
    setRedoStack([])
  }, [])

  const run = async (direction: 'undo' | 'redo') => {
    if (busy) return
    const source = direction === 'undo' ? undoStack : redoStack
    const entry = source[source.length - 1]
    if (entry === undefined) return
    setBusy(true)
    try {
      await (direction === 'undo' ? entry.undo() : entry.redo())
      if (direction === 'undo') {
        setUndoStack((current) => current.slice(0, -1))
        setRedoStack((current) => [...current, entry])
      } else {
        setRedoStack((current) => current.slice(0, -1))
        setUndoStack((current) => [...current, entry])
      }
      await callbacks.onApplied()
    } catch (error) {
      // Failed reverse calls keep the entry so the user can retry.
      callbacks.onError(error)
    } finally {
      setBusy(false)
    }
  }

  return {
    push,
    undo: () => run('undo'),
    redo: () => run('redo'),
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    busy,
    undoDepth: undoStack.length,
    redoDepth: redoStack.length,
  }
}

export type GraphUndoApi = ReturnType<typeof useGraphUndo>
