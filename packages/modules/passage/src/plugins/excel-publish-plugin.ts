import { ARTIFACTS } from "@corekg/contracts";
import type { PluginHandler, PluginManifest } from "@corekg/framework";
import { z } from "zod";
import {
  createPublisherHandler,
  type PassagePublishHandlerDeps,
} from "./publish-plugin.js";

export const EXCEL_PUBLISH_VERSION = "1.0.0";

export const excelPublishManifest: PluginManifest = {
  key: "excel.publish",
  version: EXCEL_PUBLISH_VERSION,
  kinds: ["publisher"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion, ARTIFACTS.ir],
  outputs: [ARTIFACTS.publishedVersion],
  supports: ["excel"],
  stage: true,
  defaultEnabled: true,
};

export type ExcelPublishHandlerDeps = PassagePublishHandlerDeps;

export function createExcelPublishHandler(
  deps: ExcelPublishHandlerDeps,
): PluginHandler {
  return createPublisherHandler(deps, {
    plugin: "excel.publish",
    pluginVersion: EXCEL_PUBLISH_VERSION,
  });
}
