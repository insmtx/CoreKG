import { z } from "zod";

export const IR_VERSION = "1.0" as const;

export const IR_BLOCK_TYPES = [
  "heading",
  "paragraph",
  "list",
  "table",
  "figure",
  "chart",
  "formula",
  "code",
  "caption",
  "header",
  "footer",
  "unknown",
] as const;
export type IrBlockType = (typeof IR_BLOCK_TYPES)[number];

const bbox = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .refine(([x1, y1, x2, y2]) => x1 <= x2 && y1 <= y2, "bbox must be ordered");

const location = z.object({
  page: z.number().int().positive(),
  bbox,
});

const table = z.object({
  header_rows: z.number().int().nonnegative(),
  cells: z.array(z.array(z.string())).min(1),
});

const figure = z.object({
  storage_uri: z.string().min(1),
  caption: z.string(),
});

export const irBlockSchema = z
  .object({
    id: z.string().min(1),
    order: z.number().int().positive(),
    type: z.enum(IR_BLOCK_TYPES),
    text: z.string(),
    level: z.number().int().positive().optional(),
    location,
    table: table.optional(),
    figure: figure.optional(),
    caption_of: z.string().min(1).optional(),
  })
  .superRefine((block, ctx) => {
    if (block.type === "table" && block.table === undefined) {
      ctx.addIssue({ code: "custom", message: "table block needs table" });
    }
    if (block.type !== "table" && block.table !== undefined) {
      ctx.addIssue({ code: "custom", message: "table is only allowed on table blocks" });
    }
    if (block.type === "figure" && block.figure === undefined) {
      ctx.addIssue({ code: "custom", message: "figure block needs figure" });
    }
    if (block.type !== "figure" && block.figure !== undefined) {
      ctx.addIssue({ code: "custom", message: "figure is only allowed on figure blocks" });
    }
  });

export const documentIrSchema = z
  .object({
    ir_version: z.literal(IR_VERSION),
    document_version_id: z.number().int().positive(),
    metadata: z.object({
      title: z.string(),
      language: z.string(),
      page_count: z.number().int().nonnegative(),
      parser: z.string().min(1),
      parser_version: z.string().min(1),
      partial: z.boolean(),
    }),
    blocks: z.array(irBlockSchema).min(1),
  })
  .superRefine((ir, ctx) => {
    ir.blocks.forEach((block, index) => {
      const expected = index + 1;
      if (block.order !== expected) {
        ctx.addIssue({ code: "custom", message: `order must be continuous at ${expected}` });
      }
      if (block.id !== `b${expected}`) {
        ctx.addIssue({ code: "custom", message: `id must be b${expected}` });
      }
    });
  });

export type IrBlock = z.infer<typeof irBlockSchema>;
export type DocumentIr = z.infer<typeof documentIrSchema>;
