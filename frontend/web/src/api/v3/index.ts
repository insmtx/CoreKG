import { registerCommands } from './legacy'
import { authCommands } from './domains/auth'
import { shellCommands } from './domains/shell'
import { docsCommands } from './domains/docs'

registerCommands({ ...authCommands, ...shellCommands, ...docsCommands })

export * from './legacy'
export * from './legacy-ids'
export * from './client'
