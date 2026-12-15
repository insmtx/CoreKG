import { describe, expect, it } from "vitest";
import {
  RecognitionService,
  type RecognitionGateway,
} from "../src/application/recognition-service.js";

function gatewayOf(content: string) {
  const calls: Parameters<RecognitionGateway["chat"]>[0][] = [];
  const gateway: RecognitionGateway = {
    async chat(input) {
      calls.push(input);
      return { content };
    },
  };
  return { gateway, calls };
}

describe("RecognitionService", () => {
  it("parses graph entity types from raw JSON", async () => {
    const { gateway, calls } = gatewayOf(
      JSON.stringify({ items: [{ name: "Material", description: "材料", properties: [] }] }),
    );
    const result = await new RecognitionService(gateway).recognize({
      orgId: 1,
      scene: "graph_entity_types",
      input: "Material 材料",
    });
    expect(result.items).toEqual([{ name: "Material", description: "材料", properties: [] }]);
    expect(calls[0]).toMatchObject({ orgId: 1, scene: "extraction", temperature: 0 });
    expect(JSON.stringify(calls[0]?.messages)).toContain("Material 材料");
  });

  it("strips a json code fence and applies defaults", async () => {
    const { gateway } = gatewayOf('```json\n{"items":[{"name":"Process"}]}\n```');
    const result = await new RecognitionService(gateway).recognize({
      orgId: 1,
      scene: "graph_entity_types",
      input: "Process",
    });
    expect(result.items).toEqual([{ name: "Process", description: "", properties: [] }]);
  });

  it("rejects invalid model output", async () => {
    for (const content of [
      "not json",
      '{"items":[{"name":""}]}',
      '{"items":[{"name":"Material","properties":[{"name":"p","type":"object"}]}]}',
      '{"items":[{"description":"missing name"}]}',
      "{}",
    ]) {
      const { gateway } = gatewayOf(content);
      await expect(
        new RecognitionService(gateway).recognize({
          orgId: 1,
          scene: "graph_entity_types",
          input: "x",
        }),
      ).rejects.toMatchObject({ code: "recognition_invalid_output", status: 502 });
    }
  });

  it("rejects blank input and unknown scene without calling the model", async () => {
    const { gateway, calls } = gatewayOf('{"items":[]}');
    const service = new RecognitionService(gateway);
    await expect(
      service.recognize({ orgId: 1, scene: "graph_entity_types", input: "  " }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
    await expect(service.recognize({ orgId: 1, scene: "other", input: "x" })).rejects.toMatchObject(
      { code: "invalid_argument", status: 400 },
    );
    expect(calls).toHaveLength(0);
  });
});
