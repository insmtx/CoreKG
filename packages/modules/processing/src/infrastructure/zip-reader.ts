import { inflateRawSync } from "node:zlib";
import { ParserError } from "../domain/document-ir.js";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ENTRIES = 4096;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

/** Minimal read-only ZIP reader for OOXML containers; rejects encrypted/ZIP64/bomb inputs. */
export class ZipReader {
  private readonly entries = new Map<string, ZipEntry>();

  constructor(private readonly bytes: Buffer) {
    this.index();
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  read(name: string): Buffer | undefined {
    const entry = this.entries.get(name);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.uncompressedSize > MAX_ENTRY_BYTES) {
      throw new ParserError("archive_entry_too_large");
    }
    const header = entry.localOffset;
    if (header < 0 || header + 30 > this.bytes.length) {
      throw new ParserError("invalid_archive");
    }
    if (this.bytes.readUInt32LE(header) !== LOCAL_SIGNATURE) {
      throw new ParserError("invalid_archive");
    }
    const nameLength = this.bytes.readUInt16LE(header + 26);
    const extraLength = this.bytes.readUInt16LE(header + 28);
    const dataStart = header + 30 + nameLength + extraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataStart < 0 || dataEnd > this.bytes.length) {
      throw new ParserError("invalid_archive");
    }
    const compressed = this.bytes.subarray(dataStart, dataEnd);
    let output: Buffer;
    if (entry.method === 0) {
      output = Buffer.from(compressed);
    } else if (entry.method === 8) {
      try {
        output = inflateRawSync(compressed);
      } catch {
        throw new ParserError("invalid_archive");
      }
    } else {
      throw new ParserError("unsupported_compression");
    }
    if (output.length > MAX_ENTRY_BYTES || output.length !== entry.uncompressedSize) {
      throw new ParserError("invalid_archive");
    }
    return output;
  }

  private index(): void {
    if (this.bytes.length < 22) {
      throw new ParserError("invalid_archive");
    }
    const minOffset = Math.max(0, this.bytes.length - 22 - 0xffff);
    let eocd = -1;
    for (let offset = this.bytes.length - 22; offset >= minOffset; offset -= 1) {
      if (this.bytes.readUInt32LE(offset) === EOCD_SIGNATURE) {
        eocd = offset;
        break;
      }
    }
    if (eocd < 0) {
      throw new ParserError("invalid_archive");
    }
    const totalEntries = this.bytes.readUInt16LE(eocd + 10);
    const centralSize = this.bytes.readUInt32LE(eocd + 12);
    const centralOffset = this.bytes.readUInt32LE(eocd + 16);
    if (totalEntries > MAX_ENTRIES) {
      throw new ParserError("archive_too_many_entries");
    }
    if (centralOffset + centralSize > this.bytes.length) {
      throw new ParserError("invalid_archive");
    }
    let cursor = centralOffset;
    for (let index = 0; index < totalEntries; index += 1) {
      if (cursor + 46 > this.bytes.length || this.bytes.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
        throw new ParserError("invalid_archive");
      }
      const flags = this.bytes.readUInt16LE(cursor + 8);
      if ((flags & 0x1) !== 0) {
        throw new ParserError("encrypted_archive");
      }
      const method = this.bytes.readUInt16LE(cursor + 10);
      const compressedSize = this.bytes.readUInt32LE(cursor + 20);
      const uncompressedSize = this.bytes.readUInt32LE(cursor + 24);
      const nameLength = this.bytes.readUInt16LE(cursor + 28);
      const extraLength = this.bytes.readUInt16LE(cursor + 30);
      const commentLength = this.bytes.readUInt16LE(cursor + 32);
      const localOffset = this.bytes.readUInt32LE(cursor + 42);
      if (
        compressedSize === 0xffffffff ||
        uncompressedSize === 0xffffffff ||
        localOffset === 0xffffffff
      ) {
        throw new ParserError("unsupported_zip64");
      }
      const nameStart = cursor + 46;
      const nameEnd = nameStart + nameLength;
      if (nameEnd > this.bytes.length) {
        throw new ParserError("invalid_archive");
      }
      const name = this.bytes.subarray(nameStart, nameEnd).toString("utf8");
      if (!this.entries.has(name)) {
        this.entries.set(name, {
          name,
          method,
          compressedSize,
          uncompressedSize,
          localOffset,
        });
      }
      cursor = nameEnd + extraLength + commentLength;
    }
  }
}
