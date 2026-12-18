export interface CompletionInput {
  prompt: string;
  imageDataUrl?: string;
}

export interface VisionProvider {
  complete(input: CompletionInput): Promise<string>;
}

export interface OpenAICompatibleProviderOptions {
  baseURL: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}

export class OpenAICompatibleProvider implements VisionProvider {
  private readonly options: OpenAICompatibleProviderOptions;

  constructor(options: OpenAICompatibleProviderOptions) {
    this.options = options;
  }

  async complete(input: CompletionInput): Promise<string> {
    const timeoutMs = this.options.timeoutMs ?? 60_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const url = `${this.options.baseURL.replace(/\/+$/, '')}/chat/completions`;
    const userContent = input.imageDataUrl
      ? [
          { type: 'text', text: input.prompt },
          { type: 'image_url', image_url: { url: input.imageDataUrl } },
        ]
      : input.prompt;

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify({
          model: this.options.model,
          temperature: this.options.temperature ?? 0,
          ...(this.options.maxTokens !== undefined ? { max_tokens: this.options.maxTokens } : {}),
          messages: [
            {
              role: 'system',
              content: 'You are a careful UI test analyst. Respond with JSON only, no prose outside JSON.',
            },
            { role: 'user', content: userContent },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`AI provider HTTP ${response.status}`);
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>;
        output_text?: unknown;
      };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        return content
          .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
          .join('');
      }
      if (typeof data.output_text === 'string') return data.output_text;
      throw new Error('AI provider returned malformed response');
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`AI provider timeout after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
