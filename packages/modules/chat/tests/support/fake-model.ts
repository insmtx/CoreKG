import type {
  ChatModelPort,
  PromptMessage,
  ToolCall,
  ToolChatMessage,
  ToolChatResult,
  ToolSpec,
} from "../../src/index.js";

export interface FakeToolReply {
  content?: string;
  toolCalls?: ToolCall[];
  tokensIn?: number;
  tokensOut?: number;
}

export interface FakeModelOptions {
  reply?: string;
  tokensIn?: number;
  tokensOut?: number;
  deltas?: string[];
  /** Scripted non-stream replies; the last one repeats. */
  replies?: string[];
  /** Scripted tool-calling replies; the last one repeats. */
  toolReplies?: FakeToolReply[];
  failChat?: Error;
  failChatTools?: Error;
  failStreamBeforeFirst?: Error;
  failStreamAfterFirst?: Error;
  hangOnAbort?: boolean;
  hangToolsOnAbort?: boolean;
}

export class FakeChatModel implements ChatModelPort {
  chatCalls: Array<{ messages: PromptMessage[]; temperature?: number; maxTokens?: number }> = [];
  streamCalls: Array<{ messages: PromptMessage[]; temperature?: number; maxTokens?: number }> = [];
  toolCalls: Array<{
    systemPrompt: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
  }> = [];
  private readonly options: Required<
    Omit<
      FakeModelOptions,
      | "failChat"
      | "failChatTools"
      | "failStreamBeforeFirst"
      | "failStreamAfterFirst"
      | "hangOnAbort"
      | "hangToolsOnAbort"
      | "replies"
      | "toolReplies"
    >
  > &
    Pick<
      FakeModelOptions,
      | "failChat"
      | "failChatTools"
      | "failStreamBeforeFirst"
      | "failStreamAfterFirst"
      | "hangOnAbort"
      | "hangToolsOnAbort"
      | "replies"
      | "toolReplies"
    >;

  constructor(options: FakeModelOptions = {}) {
    this.options = {
      reply: options.reply ?? "answer[1]",
      tokensIn: options.tokensIn ?? 5,
      tokensOut: options.tokensOut ?? 7,
      deltas: options.deltas ?? ["ans", "wer[1]"],
      ...(options.failChat === undefined ? {} : { failChat: options.failChat }),
      ...(options.failChatTools === undefined ? {} : { failChatTools: options.failChatTools }),
      ...(options.failStreamBeforeFirst === undefined
        ? {}
        : { failStreamBeforeFirst: options.failStreamBeforeFirst }),
      ...(options.failStreamAfterFirst === undefined
        ? {}
        : { failStreamAfterFirst: options.failStreamAfterFirst }),
      ...(options.hangOnAbort === undefined ? {} : { hangOnAbort: options.hangOnAbort }),
      ...(options.hangToolsOnAbort === undefined
        ? {}
        : { hangToolsOnAbort: options.hangToolsOnAbort }),
      ...(options.replies === undefined ? {} : { replies: options.replies }),
      ...(options.toolReplies === undefined ? {} : { toolReplies: options.toolReplies }),
    };
  }

  async chat(request: {
    messages: PromptMessage[];
    temperature?: number;
    maxTokens?: number;
    enableThinking?: boolean;
  }): Promise<{
    content: string;
    tokensIn: number;
    tokensOut: number;
  }> {
    this.chatCalls.push({
      messages: request.messages,
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
    });
    if (this.options.failChat !== undefined) {
      throw this.options.failChat;
    }
    const reply =
      this.options.replies === undefined
        ? this.options.reply
        : (this.options.replies.shift() ?? this.options.reply);
    return {
      content: reply,
      tokensIn: this.options.tokensIn,
      tokensOut: this.options.tokensOut,
    };
  }

  async chatTools(request: {
    systemPrompt: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
    signal?: AbortSignal;
  }): Promise<ToolChatResult> {
    this.toolCalls.push({
      systemPrompt: request.systemPrompt,
      messages: request.messages.map((message) => ({ ...message })),
      tools: request.tools,
    });
    if (this.options.failChatTools !== undefined) {
      throw this.options.failChatTools;
    }
    if (this.options.hangToolsOnAbort === true) {
      await new Promise<void>((_resolve, reject) => {
        const fail = () => reject(new Error("aborted"));
        if (request.signal?.aborted === true) {
          fail();
          return;
        }
        request.signal?.addEventListener("abort", fail, { once: true });
      });
    }
    const reply = this.options.toolReplies?.shift() ?? {
      content: this.options.reply,
      tokensIn: this.options.tokensIn,
      tokensOut: this.options.tokensOut,
    };
    return {
      content: reply.content ?? "",
      toolCalls: reply.toolCalls ?? [],
      tokensIn: reply.tokensIn ?? this.options.tokensIn,
      tokensOut: reply.tokensOut ?? this.options.tokensOut,
    };
  }

  async *chatStream(request: {
    messages: PromptMessage[];
    temperature?: number;
    maxTokens?: number;
    enableThinking?: boolean;
    signal?: AbortSignal;
  }): AsyncGenerator<{ delta: string; tokensOut: number | null }> {
    this.streamCalls.push({
      messages: request.messages,
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
    });
    if (this.options.failStreamBeforeFirst !== undefined) {
      throw this.options.failStreamBeforeFirst;
    }
    if (this.options.hangOnAbort === true) {
      const signal = request.signal;
      await new Promise((_resolve, reject) => {
        const fail = () => reject(new DOMException("aborted", "AbortError"));
        if (signal?.aborted === true) {
          fail();
          return;
        }
        signal?.addEventListener("abort", fail, { once: true });
      });
    }
    for (const [index, delta] of this.options.deltas.entries()) {
      if (index === 1 && this.options.failStreamAfterFirst !== undefined) {
        throw this.options.failStreamAfterFirst;
      }
      yield { delta, tokensOut: null };
    }
    yield { delta: "", tokensOut: this.options.tokensOut };
  }
}
