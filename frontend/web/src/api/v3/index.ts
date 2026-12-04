import { registerCommands } from './legacy'
import { authCommands } from './domains/auth'
import { shellCommands } from './domains/shell'
import { docsCommands } from './domains/docs'
import { searchCommands } from './domains/search'
import { chatCommands } from './domains/chat'

registerCommands({
  ...authCommands,
  ...shellCommands,
  ...docsCommands,
  ...searchCommands,
  ...chatCommands,
})

export * from './legacy'
export * from './legacy-ids'
export * from './client'
