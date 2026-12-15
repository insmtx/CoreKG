import type { AppServer } from "@corekg/framework";
import type { RecognitionService } from "../application/recognition-service.js";
import { type Authenticator, parseBody } from "./http.js";
import { recognizeBody } from "./schemas.js";

export interface RecognitionRouteDeps {
  recognitions: RecognitionService;
  authenticator: Authenticator;
}

export function registerRecognitionRoutes(app: AppServer, deps: RecognitionRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/recognitions", { preHandler: authenticate }, async (request) => {
    const body = parseBody(recognizeBody, request.body);
    return deps.recognitions.recognize({
      orgId: principalOf(request).orgId,
      scene: body.scene,
      input: body.input,
      ...(body.context === undefined ? {} : { context: body.context }),
    });
  });
}
