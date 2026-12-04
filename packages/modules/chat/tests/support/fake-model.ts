import type { ChatModelPort, PromptMessage } from "../../src/index.js";

export interface FakeModelOptions {
  reply?: string;
  tokensIn?: number;
  tokensOut?: number;
  deltas?: string[];
  failChat?: Error;
  failStreamBeforeFirst?: Error;
  failStreamAfterFirst?: Error;
  hangOnAbort?: boolean;
}

export class FakeChatModel implements ChatModelPort {
  chatCalls: Array<{ messages: PromptMessage[] }> = [];
  streamCalls: Array<{ messages: PromptMessage[] }> = [];
  private readonly options: Required<Omit<FakeModelOptions, "failChat" | "failStreamBeforeFirst" | "failStreamAfterFirst" | "hangOnAbort">> &
    Pick<FakeModelOptions, "failChat" | "failStreamBeforeFirst" | "failStreamAfterFirst" | "hangOnAbort">;

  constructor(options: FakeModelOptions = {}) {
    this.options = {
      reply: options.reply ?? "answer[1]",
      tokensIn: options.tokensIn ?? 5,
      tokensOut: options.tokensOut ?? 7,
      deltas: options.deltas ?? ["ans", "wer[1]"],
      ...(options.failChat === undefined ? {} : { failChat: options.failChat }),
      ...(options.failStreamBeforeFirst === undefined
        ? {}
        : { failStreamBeforeFirst: options.failStreamBeforeFirst }),
      ...(options.failStreamAfterFirst === undefined
        ? {}
        : { failStreamAfterFirst: options.failStreamAfterFirst }),
      ...(options.hangOnAbort === undefined ? {} : { hangOnAbort: options.hangOnAbort }),
    };
  }

  async chat(request: { messages: PromptMessage[] }): Promise<{
    content: string;
    tokensIn: number;
    tokensOut: number;
  }> {
    this.chatCalls.push({ messages: request.messages });
    if (this.options.failChat !== undefined) {
      throw this.options.failChat;
    }
    return {
      content: this.options.reply,
      tokensIn: this.options.tokensIn,
      tokensOut: this.options.tokensOut,
    };
  }

  async *chatStream(request: {
    messages: PromptMessage[];
    signal?: AbortSignal;
  }): AsyncGenerator<{ delta: string; tokensOut: number | null }> {
    this.streamCalls.push({ messages: request.messages });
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
