import {
  createPluginCatalog,
  type ParserExecution,
  type PluginCatalog,
  type PluginManifest,
} from "@corekg/framework";
import {
  PARSERS,
  parserNameOfPluginKey,
  parserPluginKey,
  parserPluginManifests,
  parserPluginManifestOf,
  type ParserName,
} from "./parser-plugins.js";

export { PARSERS, parserPluginKey, parserPluginManifestOf, parserPluginManifests };
export type { ParserExecution, ParserName };

export type ParserRoute = ParserName | { unsupported: string };

export interface ParserResolution {
  name: ParserName;
  plugin: PluginManifest;
  execution: ParserExecution;
}

export interface ParserResolver {
  resolve(input: { mimeType: string; fileName: string }): ParserResolution | { unsupported: string };
}

export function createBuiltInParserCatalog(): PluginCatalog {
  return createPluginCatalog(parserPluginManifests);
}

/**
 * Builds a resolver from registered parser plugin manifests: mime wins, and
 * the extension is only a fallback when no manifest claims the mime.
 */
export function createParserResolver(
  catalog: PluginCatalog = createBuiltInParserCatalog(),
): ParserResolver {
  const plugins = catalog
    .list()
    .flatMap((plugin) => {
      if (!plugin.kinds.includes("parser") || plugin.parser === undefined) {
        return [];
      }
      const name = parserNameOfPluginKey(plugin.key);
      return name === undefined ? [] : [{ name, plugin }];
    });

  return {
    resolve(input) {
      const mime = input.mimeType.split(";")[0]!.trim().toLowerCase();
      if (mime !== "") {
        const byMime = plugins.find(({ plugin }) =>
          plugin.parser!.mimeTypes.some((item) => item.toLowerCase() === mime),
        );
        if (byMime !== undefined) {
          return resolutionOf(byMime.name, byMime.plugin);
        }
      }
      const extension = extensionOf(input.fileName);
      if (extension !== "") {
        const byExtension = plugins.find(({ plugin }) =>
          plugin.parser!.extensions.some((item) => item.toLowerCase() === extension),
        );
        if (byExtension !== undefined) {
          return resolutionOf(byExtension.name, byExtension.plugin);
        }
      }
      return { unsupported: input.mimeType === "" ? extension || "unknown" : input.mimeType };
    },
  };
}

const defaultResolver = createParserResolver();

/** Backwards-compatible helper; accepts a resolver to honour a custom catalog. */
export function routeParser(
  input: { mimeType: string; fileName: string },
  resolver: ParserResolver = defaultResolver,
): ParserRoute {
  const resolved = resolver.resolve(input);
  return "unsupported" in resolved ? resolved : resolved.name;
}

function resolutionOf(name: string, plugin: PluginManifest): ParserResolution {
  return { name, plugin, execution: plugin.parser!.execution };
}

function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf(".");
  return index <= 0 ? "" : fileName.slice(index + 1).toLowerCase();
}
