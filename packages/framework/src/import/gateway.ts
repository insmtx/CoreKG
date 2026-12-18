export interface ImportModelGateway {
  chat(input: {
    orgId: number;
    scene: "qa";
    messages: Array<{ role: "system" | "user"; content: string }>;
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ content: string }>;
}
