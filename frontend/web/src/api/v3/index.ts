import { registerCommands } from './legacy'
import { authCommands } from './domains/auth'
import { shellCommands } from './domains/shell'

registerCommands({ ...authCommands, ...shellCommands })

export * from './legacy'
export * from './legacy-ids'
export * from './client'
