import { describe, expect, it } from "vitest";
import { redactAuditValue } from "../src/audit/audit-log.js";

describe("audit redaction", () => {
  it("masks sensitive fields recursively and keeps ordinary fields", () => {
    const redacted = redactAuditValue({
      title: "policy",
      content_hash: "abc",
      sql_sha256: "def",
      storage_uri: "s3://bucket/key",
      email: "a@example.com",
      nested: {
        phone: "13800000000",
        password: "pw",
        apiKey: "key",
        token_ref: "SOURCE_TOKEN",
        authorization: "Bearer x",
        secret_value: "s",
      },
      list: [{ email: "b@example.com", status: "active" }],
      file_content: "raw bytes",
      sql: "select * from users",
      dsn: "postgres://user:pass@host/db",
      body: Buffer.from("bytes"),
    });
    expect(redacted).toEqual({
      title: "policy",
      content_hash: "abc",
      sql_sha256: "def",
      storage_uri: "s3://bucket/key",
      email: "[REDACTED]",
      nested: {
        phone: "[REDACTED]",
        password: "[REDACTED]",
        apiKey: "[REDACTED]",
        token_ref: "[REDACTED]",
        authorization: "[REDACTED]",
        secret_value: "[REDACTED]",
      },
      list: [{ email: "[REDACTED]", status: "active" }],
      file_content: "[REDACTED]",
      sql: "[REDACTED]",
      dsn: "[REDACTED]",
      body: "[REDACTED]",
    });
  });

  it("masks arrays under sensitive keys and preserves nulls", () => {
    expect(
      redactAuditValue({
        emails: ["a@example.com"],
        email: null,
        tokens: [{ value: "t" }],
        ok: [1, 2],
      }),
    ).toEqual({
      emails: "[REDACTED]",
      email: null,
      tokens: "[REDACTED]",
      ok: [1, 2],
    });
  });
});
