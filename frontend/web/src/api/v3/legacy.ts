export type LegacyHandler = (data: any, config?: any) => Promise<any> | any

const handlers = new Map<string, LegacyHandler>()

export class UnsupportedCommandError extends Error {
  readonly command: string

  constructor(command: string) {
    super(`command not supported in V3: ${command}`)
    this.name = 'UnsupportedCommandError'
    this.command = command
  }
}

export function registerCommands(map: Record<string, LegacyHandler>): void {
  for (const [command, handler] of Object.entries(map)) {
    if (handlers.has(command)) {
      throw new Error(`duplicate legacy command: ${command}`)
    }
    handlers.set(command, handler)
  }
}

export function isCommandRegistered(command: string): boolean {
  return handlers.has(command)
}

export function runLegacy(command: string, data?: any, config?: any): Promise<any> {
  const handler = handlers.get(command)
  if (!handler) {
    return Promise.reject(new UnsupportedCommandError(command))
  }
  return Promise.resolve().then(() => handler(data, config))
}
