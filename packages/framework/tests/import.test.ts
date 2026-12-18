import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { describe, expect, it } from "vitest";
import {
  AppError,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
  parseImportArray,
  readImportMultipart,
  readImportText,
  stripCodeFence,
} from "../src/index.js";

async function rejection(value: Promise<unknown> | (() => unknown)): Promise<AppError> {
  try {
    await (typeof value === "function" ? value() : value);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("expected promise to reject with AppError");
}

function multipartForm(parts: Array<
  | { kind: "field"; name: string; value: string }
  | { kind: "file"; name: string; filename: string; body: Buffer; mimeType?: string }
>) {
  const boundary = "----corekgimportboundary";
  const chunks: Buffer[] = [];
  for (const part of parts) {
    if (part.kind === "field") {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}\r\n`,
        ),
      );
    } else {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n` +
            `Content-Type: ${part.mimeType ?? "text/plain"}\r\n\r\n`,
        ),
        part.body,
        Buffer.from("\r\n"),
      );
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("import limits", () => {
  it("exposes the platform limits", () => {
    expect(IMPORT_MAX_FILE_BYTES).toBe(1024 * 1024);
    expect(IMPORT_MAX_TEXT_CHARS).toBe(20_000);
    expect(IMPORT_MAX_ITEMS).toBe(200);
  });
});

describe("readImportText", () => {
  it("reads txt content", async () => {
    await expect(readImportText("notes.TXT", Buffer.from("hello 世界"))).resolves.toBe(
      "hello 世界",
    );
  });

  it("rejects unsupported extensions with the default error prefix", async () => {
    const error = await rejection(readImportText("notes.pdf", Buffer.from("x")));
    expect(error.code).toBe("invalid_argument");
    expect(error.status).toBe(400);
    expect(error.message).toBe("import_file_unsupported");
  });

  it("uses a custom error prefix", async () => {
    const error = await rejection(
      readImportText("notes.pdf", Buffer.from("x"), { errorPrefix: "lexicon_import" }),
    );
    expect(error.message).toBe("lexicon_import_file_unsupported");
  });

  it("rejects empty files", async () => {
    const error = await rejection(readImportText("notes.txt", Buffer.alloc(0)));
    expect(error.message).toBe("import_file_empty");
  });

  it("rejects files over maxFileBytes", async () => {
    const error = await rejection(
      readImportText("notes.txt", Buffer.alloc(IMPORT_MAX_FILE_BYTES + 1, 97)),
    );
    expect(error.message).toBe("import_file_too_large");
  });

  it("rejects text over maxTextChars", async () => {
    const error = await rejection(
      readImportText("notes.txt", Buffer.from("a".repeat(IMPORT_MAX_TEXT_CHARS + 1))),
    );
    expect(error.message).toBe("import_text_too_long");
  });

  it("rejects corrupted xlsx as unreadable", async () => {
    const error = await rejection(readImportText("broken.xlsx", Buffer.from("not a zip")));
    expect(error.code).toBe("invalid_argument");
    expect(error.message).toBe("import_file_unreadable");
  });

  it("reads csv rows as tab-separated text without empty rows", async () => {
    const csv = "word,children\n知识库,文档库;资料库\n\nRAG,检索增强\n";
    await expect(readImportText("terms.csv", Buffer.from(csv))).resolves.toBe(
      "word\tchildren\n知识库\t文档库;资料库\nRAG\t检索增强",
    );
  });
});

describe("extract helpers", () => {
  it("strips markdown code fences", () => {
    expect(stripCodeFence("```json\n[1,2]\n```")).toBe("[1,2]");
    expect(stripCodeFence("  [1]  ")).toBe("[1]");
  });

  it("parses arrays inside code fences", () => {
    expect(parseImportArray('```json\n[{"a":1}]\n```', {
      maxItems: 10,
      errorCode: "custom_invalid",
    })).toEqual([{ a: 1 }]);
  });

  it("rejects non-array JSON with the given error code", async () => {
    const error = await rejection(
      () => parseImportArray('{"a":1}', { maxItems: 10, errorCode: "custom_invalid" }),
    );
    expect(error.code).toBe("invalid_argument");
    expect(error.status).toBe(400);
    expect(error.message).toBe("custom_invalid");
  });

  it("rejects arrays over maxItems with the given error code", async () => {
    const error = await rejection(
      () => parseImportArray("[1,2,3]", { maxItems: 2, errorCode: "too_many_items" }),
    );
    expect(error.message).toBe("too_many_items");
  });
});

describe("readImportMultipart", () => {
  async function appWith(handler: (request: Parameters<typeof readImportMultipart>[0]) => Promise<unknown>) {
    const app = Fastify();
    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) {
        return reply.status(error.status).send({ code: error.code, message: error.message });
      }
      return reply.status(500).send({ message: String(error) });
    });
    await app.register(multipart);
    app.post("/upload", async (request) => {
      const result = await handler(request);
      if (typeof result === "object" && result !== null && "file" in result) {
        const file = (result as { file: { name: string; mimeType: string; body: Buffer } }).file;
        return { ...result, file: { ...file, body: file.body.toString("utf8") } };
      }
      return result;
    });
    return app;
  }

  it("reads fields and a single file with mime type", async () => {
    const app = await appWith((request) => readImportMultipart(request));
    const form = multipartForm([
      { kind: "field", name: "namespace_id", value: "ns1" },
      { kind: "file", name: "file", filename: "notes.txt", body: Buffer.from("hi"), mimeType: "text/plain" },
    ]);
    const response = await app.inject({ method: "POST", url: "/upload", ...form });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      file: { name: "notes.txt", mimeType: "text/plain", body: "hi" },
      fields: { namespace_id: "ns1" },
    });
    await app.close();
  });

  it("rejects a missing file with file_required", async () => {
    const app = await appWith((request) => readImportMultipart(request));
    const form = multipartForm([{ kind: "field", name: "namespace_id", value: "ns1" }]);
    const response = await app.inject({ method: "POST", url: "/upload", ...form });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe("file_required");
    await app.close();
  });

  it("rejects multiple files with multiple_files", async () => {
    const app = await appWith((request) => readImportMultipart(request));
    const form = multipartForm([
      { kind: "file", name: "file", filename: "a.txt", body: Buffer.from("a") },
      { kind: "file", name: "file", filename: "b.txt", body: Buffer.from("b") },
    ]);
    const response = await app.inject({ method: "POST", url: "/upload", ...form });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe("multiple_files");
    await app.close();
  });

  it("rejects streaming files over maxFileBytes with the custom prefix", async () => {
    const app = await appWith((request) =>
      readImportMultipart(request, { errorPrefix: "lexicon_import" }),
    );
    const form = multipartForm([
      {
        kind: "file",
        name: "file",
        filename: "big.txt",
        body: Buffer.alloc(IMPORT_MAX_FILE_BYTES + 1, 97),
      },
    ]);
    const response = await app.inject({ method: "POST", url: "/upload", ...form });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe("lexicon_import_file_too_large");
    await app.close();
  });
});
