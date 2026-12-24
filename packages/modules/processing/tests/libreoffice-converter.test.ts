import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OfficeConversionError,
  createLibreOfficeConverter,
  modernFileName,
  resolveLibreOfficeBinary,
} from "../src/index.js";

type ExecCallback = (
  error: (Error & { killed?: boolean; code?: unknown }) | null,
  stdout: string,
  stderr: string,
) => void;

describe("legacy Office converter", () => {
  it("resolves an explicit binary and modern output names", () => {
    expect(resolveLibreOfficeBinary({ LIBREOFFICE_BIN: "/opt/lo/soffice" })).toBe(
      "/opt/lo/soffice",
    );
    expect(modernFileName("C:\\docs\\report.doc", "docx")).toBe("report.docx");
    expect(modernFileName("report", "xlsx")).toBe("report.xlsx");
  });

  it("converts legacy bytes through LibreOffice into the target format", async () => {
    const seen: { binary?: string; args?: readonly string[]; input?: Buffer } = {};
    const converter = createLibreOfficeConverter({
      binary: "soffice",
      execFile: (binary, args, _options, callback: ExecCallback) => {
        seen.binary = binary;
        seen.args = args;
        const outDirIndex = args.indexOf("--outdir");
        const outDir = args[outDirIndex + 1]!;
        const inputPath = args[args.length - 1]!;
        seen.input = readFileSync(inputPath);
        mkdirSync(dirname(outDir), { recursive: true });
        writeFileSync(`${outDir}/source.docx`, Buffer.from("converted-docx"));
        callback(null, "", "");
      },
    });
    const result = await converter.convert({
      bytes: Buffer.from("legacy-doc"),
      fileName: "contract.doc",
      target: "docx",
    });
    expect(seen.binary).toBe("soffice");
    expect(seen.args).toContain("--convert-to");
    expect(seen.args).toContain("docx");
    expect(seen.args?.[seen.args.indexOf("--convert-to") + 1]).toBe("docx");
    expect(seen.input?.toString()).toBe("legacy-doc");
    expect(result.bytes.toString()).toBe("converted-docx");
    expect(result.fileName).toBe("contract.docx");
  });

  it("maps missing binaries, timeouts and failures to clear conversion errors", async () => {
    const noBinary = createLibreOfficeConverter({
      binary: "soffice",
      execFile: (_binary, _args, _options, callback: ExecCallback) => {
        callback(Object.assign(new Error("spawn soffice ENOENT"), { code: "ENOENT" }), "", "");
      },
    });
    await expect(
      noBinary.convert({ bytes: Buffer.from("x"), fileName: "a.doc", target: "docx" }),
    ).rejects.toMatchObject({ reason: expect.stringContaining("office_converter_unavailable") });

    const timeout = createLibreOfficeConverter({
      binary: "soffice",
      execFile: (_binary, _args, _options, callback: ExecCallback) => {
        callback(Object.assign(new Error("timeout"), { killed: true }), "", "");
      },
    });
    await expect(
      timeout.convert({ bytes: Buffer.from("x"), fileName: "a.ppt", target: "pptx" }),
    ).rejects.toMatchObject({ reason: "office_conversion_timeout" });

    const failed = createLibreOfficeConverter({
      binary: "soffice",
      execFile: (_binary, _args, _options, callback: ExecCallback) => {
        callback(new Error("exit 1"), "", "source file could not be loaded");
      },
    });
    await expect(
      failed.convert({ bytes: Buffer.from("x"), fileName: "a.xls", target: "xlsx" }),
    ).rejects.toMatchObject({
      reason: "office_conversion_failed:source file could not be loaded",
    });
    expect(new OfficeConversionError("x").reason).toBe("x");
  });

  it("rejects oversized legacy files before invoking LibreOffice", async () => {
    let invoked = false;
    const converter = createLibreOfficeConverter({
      binary: "soffice",
      maxBytes: 1024,
      execFile: (_binary, _args, _options, callback: ExecCallback) => {
        invoked = true;
        callback(null, "", "");
      },
    });
    await expect(
      converter.convert({
        bytes: Buffer.alloc(1025),
        fileName: "huge.doc",
        target: "docx",
      }),
    ).rejects.toMatchObject({ reason: "office_conversion_file_too_large" });
    expect(invoked).toBe(false);
  });
});
