import { execFile as nodeExecFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  OfficeConversionError,
  modernFileName,
  type LegacyOfficeConversionInput,
  type LegacyOfficeConversionResult,
  type LegacyOfficeConverter,
  type LegacyOfficeTarget,
} from "../application/office-converter.js";

type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; windowsHide?: boolean; maxBuffer?: number },
  callback: (error: (Error & { killed?: boolean; code?: unknown }) | null, stdout: string, stderr: string) => void,
) => void;

export interface LibreOfficeConverterOptions {
  env?: NodeJS.ProcessEnv;
  /** Test seam; production uses node:child_process.execFile. */
  execFile?: ExecFileLike;
  /** Skips binary discovery when given. */
  binary?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;
const WINDOWS_CANDIDATES = [
  "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
  "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
];
const SOURCE_EXTENSION: Record<LegacyOfficeTarget, string> = {
  docx: "doc",
  pptx: "ppt",
  xlsx: "xls",
};

export function resolveLibreOfficeBinary(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const explicit = (env.LIBREOFFICE_BIN ?? env.SOFFICE_BIN ?? "").trim();
  if (explicit !== "") {
    return explicit;
  }
  const names = process.platform === "win32"
    ? ["soffice.exe", "soffice.com"]
    : ["soffice", "libreoffice"];
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (dir.trim() === "") continue;
    for (const name of names) {
      const candidate = join(dir.trim().replace(/^"|"$/g, ""), name);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  if (process.platform === "win32") {
    for (const candidate of WINDOWS_CANDIDATES) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  } else if (process.platform === "darwin") {
    for (const candidate of [
      "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      "/opt/homebrew/bin/soffice",
    ]) {
      if (existsSync(candidate)) return candidate;
    }
  } else {
    for (const candidate of ["/usr/bin/soffice", "/usr/bin/libreoffice", "/usr/local/bin/soffice"]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export function createLibreOfficeConverter(
  options: LibreOfficeConverterOptions = {},
): LegacyOfficeConverter {
  const env = options.env ?? process.env;
  const execFile = options.execFile ?? (nodeExecFile as unknown as ExecFileLike);
  const timeoutMs = options.timeoutMs ?? positiveInt(env.LIBREOFFICE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const maxBytes =
    options.maxBytes ?? positiveInt(env.LIBREOFFICE_MAX_BYTES, DEFAULT_MAX_BYTES);
  return {
    async convert(input: LegacyOfficeConversionInput): Promise<LegacyOfficeConversionResult> {
      if (input.bytes.byteLength > maxBytes) {
        throw new OfficeConversionError("office_conversion_file_too_large");
      }
      const target = input.target;
      if (target !== "docx" && target !== "pptx" && target !== "xlsx") {
        throw new OfficeConversionError(`office_conversion_target_invalid:${String(target)}`);
      }
      const binary = options.binary ?? resolveLibreOfficeBinary(env);
      if (binary === undefined) {
        throw new OfficeConversionError(
          "office_converter_unavailable:Install LibreOffice or set LIBREOFFICE_BIN",
        );
      }
      const workdir = mkdtempSync(join(tmpdir(), "corekg-office-"));
      const profileDir = join(workdir, "profile");
      const outDir = join(workdir, "out");
      const inputPath = join(workdir, `source.${SOURCE_EXTENSION[target]}`);
      try {
        mkdirSync(profileDir, { recursive: true });
        mkdirSync(outDir, { recursive: true });
        writeFileSync(inputPath, input.bytes);
        const args = [
          "--headless",
          "--norestore",
          "--invisible",
          "--nolockcheck",
          "--nodefault",
          `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
          "--convert-to",
          target,
          "--outdir",
          outDir,
          inputPath,
        ];
        await runExecFile(execFile, binary, args, timeoutMs);
        const expected = join(outDir, `source.${target}`);
        if (!existsSync(expected)) {
          const produced = readdirSync(outDir).find((name) =>
            name.toLowerCase().endsWith(`.${target}`),
          );
          if (produced === undefined) {
            throw new OfficeConversionError("office_conversion_output_missing");
          }
          const bytes = readFileSync(join(outDir, produced));
          return { bytes, fileName: modernFileName(input.fileName, target) };
        }
        return { bytes: readFileSync(expected), fileName: modernFileName(input.fileName, target) };
      } finally {
        rmSync(workdir, { recursive: true, force: true });
      }
    },
  };
}

function runExecFile(
  execFile: ExecFileLike,
  binary: string,
  args: readonly string[],
  timeout: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      execFile(
        binary,
        args,
        { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (error, _stdout, stderr) => {
          if (error === null || error === undefined) {
            resolve();
            return;
          }
          if (error.killed === true) {
            reject(new OfficeConversionError("office_conversion_timeout"));
            return;
          }
          if ((error as { code?: unknown }).code === "ENOENT") {
            reject(
              new OfficeConversionError(
                "office_converter_unavailable:Install LibreOffice or set LIBREOFFICE_BIN",
              ),
            );
            return;
          }
          const detail = String(stderr ?? "").trim().slice(0, 300);
          reject(
            new OfficeConversionError(
              detail === ""
                ? `office_conversion_failed:${error.message}`
                : `office_conversion_failed:${detail}`,
            ),
          );
        },
      );
    } catch (error) {
      reject(
        new OfficeConversionError(
          `office_conversion_failed:${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  });
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

