export interface NamespacePluginGate {
  isEnabled(namespaceId: number, pluginKey: string): Promise<boolean>;
  isAnyEnabled(namespaceId: number, pluginKeys: readonly string[]): Promise<boolean>;
  requireEnabled(namespaceId: number, pluginKey: string): Promise<void>;
}

export const allowAllPluginGate: NamespacePluginGate = {
  async isEnabled(): Promise<boolean> {
    return true;
  },
  async isAnyEnabled(): Promise<boolean> {
    return true;
  },
  async requireEnabled(): Promise<void> {},
};
