import { z } from "zod";
import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";

export interface RecognitionChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Structural match for the model gateway's chat entry point. */
export interface RecognitionGateway {
  chat(input: {
    orgId: Id;
    scene: "extraction";
    messages: RecognitionChatMessage[];
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ content: string }>;
}

export interface RecognizedGraphProperty {
  name: string;
  type: "string" | "number" | "time" | "bool";
  required: boolean;
}

export interface RecognizedGraphTag {
  name: string;
  description: string;
  properties: RecognizedGraphProperty[];
}

export interface RecognitionResult {
  items: RecognizedGraphTag[];
}

interface RecognitionScene {
  buildMessages(input: string, context: Record<string, unknown> | undefined): RecognitionChatMessage[];
  parse(content: string): RecognitionResult;
}

const graphEntityTypesOutput = z.strictObject({
  items: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(64),
        description: z.string().max(2000).default(""),
        properties: z
          .array(
            z.strictObject({
              name: z.string().trim().min(1).max(64),
              type: z.enum(["string", "number", "time", "bool"]),
              required: z.boolean().default(false),
            }),
          )
          .max(50)
          .default([]),
      }),
    )
    .max(100),
});

const GRAPH_ENTITY_TYPES_PROMPT = `你是知识图谱本体建模助手。从用户文本中识别实体类型，仅输出严格 JSON，不要输出解释或 Markdown。
输出格式：{"items":[{"name":"类型名","description":"中文说明","properties":[{"name":"属性名","type":"string|number|time|bool","required":false}]}]}
规则：
- type 只能是 string、number、time、bool。
- 只有用户文本明确列出属性名或类型时才填 properties，否则返回空数组。
- 保留输入中的类型名称与说明，不凭空扩展输入没有的类型。
- 最多返回 100 条。`;

function parseJsonOutput(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  try {
    return JSON.parse(fenced ? (fenced[1] as string) : trimmed);
  } catch {
    throw new AppError("recognition_invalid_output", 502, "model returned invalid recognition output");
  }
}

const SCENES: Record<string, RecognitionScene> = {
  graph_entity_types: {
    buildMessages(input, context) {
      return [
        { role: "system", content: GRAPH_ENTITY_TYPES_PROMPT },
        {
          role: "user",
          content:
            context === undefined
              ? input
              : `${input}\n\n补充上下文：${JSON.stringify(context)}`,
        },
      ];
    },
    parse(content) {
      const parsed = parseJsonOutput(content);
      const result = graphEntityTypesOutput.safeParse(parsed);
      if (!result.success) {
        throw new AppError(
          "recognition_invalid_output",
          502,
          "model returned invalid recognition output",
        );
      }
      return { items: result.data.items };
    },
  },
};

export class RecognitionService {
  constructor(private readonly gateway: RecognitionGateway) {}

  async recognize(input: {
    orgId: Id;
    scene: string;
    input: string;
    context?: Record<string, unknown>;
  }): Promise<RecognitionResult> {
    const scene = SCENES[input.scene];
    if (scene === undefined) {
      throw new AppError("invalid_argument", 400, `unsupported recognition scene: ${input.scene}`);
    }
    const text = input.input.trim();
    if (text === "") {
      throw new AppError("invalid_argument", 400, "recognition input is required");
    }
    const result = await this.gateway.chat({
      orgId: input.orgId,
      scene: "extraction",
      messages: scene.buildMessages(text, input.context),
      temperature: 0,
      maxTokens: 2000,
    });
    return scene.parse(result.content);
  }
}
