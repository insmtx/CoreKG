import type { GraphChatBundle, GraphChatPort } from "../../src/application/ports.js";

export function graphWith(
  bundles: GraphChatBundle[] = [
    {
      graphPublicId: "g1",
      graphName: "DemoGraph",
      nodes: [
        {
          publicId: "n1",
          name: "退货政策",
          className: "Policy",
          properties: { days: 14 },
        },
      ],
      relations: [
        {
          publicId: "r1",
          type: "包含",
          subjectPublicId: "n1",
          objectPublicId: "n2",
          subjectName: "退货政策",
          objectName: "n2",
        },
      ],
      evidence: [
        {
          publicId: "ev1",
          content: "14 天无理由退货",
          page: 2,
          targetType: "entity",
        },
      ],
    },
  ],
): GraphChatPort {
  return {
    async collect() {
      return bundles;
    },
  };
}
