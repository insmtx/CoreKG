import { startTelemetry } from "@corekg/framework/telemetry";

startTelemetry({
  service: "insgraph",
  ...(process.env.NODE_ENV === undefined ? {} : { env: process.env.NODE_ENV }),
});
