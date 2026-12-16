import {
  allowAllPluginGate,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { RecognitionService } from "../application/recognition-service.js";
import {
  type Authenticator,
  type NamespaceDirectory,
  parseBody,
  resolveNamespace,
} from "./http.js";
import { recognizeBody } from "./schemas.js";

export interface RecognitionRouteDeps {
  recognitions: RecognitionService;
  authenticator: Authenticator;
  namespaceDirectory: NamespaceDirectory;
  gate?: NamespacePluginGate;
}

export function registerRecognitionRoutes(app: AppServer, deps: RecognitionRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  app.post("/v3/recognitions", { preHandler: authenticate }, async (request) => {
    const body = parseBody(recognizeBody, request.body);
    // shortcut: namespace_id is optional so the current graph editor keeps working; always gate once callers send it.
    if (body.namespace_id !== undefined) {
      const namespaceId = await resolveNamespace(
        deps.namespaceDirectory,
        principalOf(request).orgId,
        body.namespace_id,
      );
      await gate.requireEnabled(namespaceId, "semantic.graph");
    }
    return deps.recognitions.recognize({
      orgId: principalOf(request).orgId,
      scene: body.scene,
      input: body.input,
      ...(body.context === undefined ? {} : { context: body.context }),
    });
  });
}
