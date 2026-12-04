import { registerCommands } from './legacy'
import { authCommands } from './domains/auth'
import { shellCommands } from './domains/shell'
import { docsCommands } from './domains/docs'
import { searchCommands } from './domains/search'
import { chatCommands } from './domains/chat'
import { dbCommands } from './domains/db'
import { excelCommands } from './domains/excel'
import { tenancyCommands } from './domains/tenancy'
import { modelCommands } from './domains/models'

registerCommands({
  ...authCommands,
  ...shellCommands,
  ...docsCommands,
  ...searchCommands,
  ...chatCommands,
  ...dbCommands,
  ...excelCommands,
  ...tenancyCommands,
  ...modelCommands,
})

export * from './legacy'
export * from './legacy-ids'
export * from './client'
