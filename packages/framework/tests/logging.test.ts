import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/index.js";

function capture(): { stream: Writable; lines: () => string[] } {
  let output = "";
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  return { stream, lines: () => output.trim().split("\n").filter(Boolean) };
}

describe("createLogger", () => {
  it("writes structured json with the service name", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    logger.info({ traceId: "t1" }, "started");
    const [line] = sink.lines();
    const record = JSON.parse(line ?? "{}");
    expect(record).toMatchObject({ service: "corekg", msg: "started", traceId: "t1" });
  });

  it("redacts credentials", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "info", destination: sink.stream });
    logger.info({ password: "secret", headers: { authorization: "Bearer x" } }, "login");
    const [line] = sink.lines();
    const record = JSON.parse(line ?? "{}");
    expect(record.password).toBe("[redacted]");
    expect(record.headers.authorization).toBe("[redacted]");
  });

  it("honours the level", () => {
    const sink = capture();
    const logger = createLogger({ service: "corekg", level: "warn", destination: sink.stream });
    logger.info("hidden");
    logger.warn("shown");
    expect(sink.lines()).toHaveLength(1);
  });
});
