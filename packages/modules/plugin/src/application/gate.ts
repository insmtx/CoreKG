import { sql } from "kysely";
import {
  AppError,
  type Db,
  type NamespacePluginGate,
  type PluginCatalog,
} from "@corekg/framework";

/**
 * Queries the active row on every call (no cache); a hot-path cache is a later
 * concern. `namespaceId` is already the org-scoped internal id, and rows are
 * unique per (namespace_id, plugin_key), so no extra org filter is needed here.
 */
export function createNamespacePluginGate(deps: {
  db: Db;
  catalog: PluginCatalog;
}): NamespacePluginGate {
  const isEnabled = async (namespaceId: number, pluginKey: string): Promise<boolean> => {
    const manifest = deps.catalog.getByKey(pluginKey);
    if (manifest === undefined) {
      return false;
    }
    const rows = await sql<{ enabled: boolean }>`
      select enabled from namespace_plugins
      where namespace_id = ${namespaceId} and plugin_key = ${pluginKey} and status = 'active'
      limit 1
    `.execute(deps.db);
    return rows.rows[0]?.enabled ?? manifest.defaultEnabled ?? true;
  };

  return {
    isEnabled,
    async isAnyEnabled(namespaceId, pluginKeys) {
      for (const key of pluginKeys) {
        if (await isEnabled(namespaceId, key)) {
          return true;
        }
      }
      return false;
    },
    async requireEnabled(namespaceId, pluginKey) {
      if (!(await isEnabled(namespaceId, pluginKey))) {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${pluginKey}`);
      }
    },
  };
}
