import Anthropic from '@anthropic-ai/sdk';
import type { z } from 'zod';
import { HttpError } from '../lib/errors';

/** Genie tasks. Providers may use `task` + `input` (offline heuristics) or the prompts (LLMs). */
export type GenieTask = 'answer' | 'questions' | 'chapters' | 'summary' | 'rewrite' | 'translate';

export interface GenerateRequest<T> {
  task: GenieTask;
  /** Structured task input, for providers that do not use the prompts. */
  input: Record<string, unknown>;
  /** Stable instructions (cached by providers that support prompt caching). */
  system: string;
  /** Large, untrusted reference material (transcript excerpts), kept apart from instructions. */
  context?: string;
  /** The specific request. */
  prompt: string;
  /** JSON schema for the reply (structured output). */
  jsonSchema: Record<string, unknown>;
  /** Validates the reply; output that does not validate is an error. */
  schema: z.ZodType<T>;
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high';
}

export interface GenerateResult<T> {
  data: T;
  provider: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

/** Any text-generation backend that can return JSON matching a schema. */
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>>;
}

export class AiError extends HttpError {
  constructor(code: string, message: string, status = 502) {
    super(status, code, message);
  }
}

export interface AnthropicOptions {
  apiKey?: string;
  model: string;
  /** Injected transport, for tests. */
  fetch?: typeof fetch;
  baseURL?: string;
}

/**
 * Claude via the official SDK. Uses structured outputs for JSON replies, adaptive thinking
 * with an explicit effort, prompt caching on the reference material, and server-side
 * fallbacks so a request a safety classifier declines is retried on a fallback model.
 */
export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic';
  readonly model: string;
  private readonly client: Anthropic;

  constructor(opts: AnthropicOptions) {
    this.model = opts.model;
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
      maxRetries: 2,
      timeout: 120_000,
    });
  }

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    if (req.context) {
      content.push({
        type: 'text',
        text: `<reference>\n${req.context}\n</reference>`,
        cache_control: { type: 'ephemeral' },
      });
    }
    content.push({ type: 'text', text: req.prompt });

    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await this.client.beta.messages
        .stream({
          model: this.model,
          max_tokens: req.maxTokens ?? 16_000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content }],
          output_config: {
            effort: req.effort ?? 'medium',
            format: { type: 'json_schema', schema: req.jsonSchema },
          },
        })
        .finalMessage();
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError)
        throw new AiError('ai_rate_limited', 'The AI provider is busy. Try again shortly.', 503);
      if (err instanceof Anthropic.AuthenticationError)
        throw new AiError('ai_not_configured', 'The AI provider rejected the API key.', 503);
      if (err instanceof Anthropic.BadRequestError)
        throw new AiError('ai_bad_request', `The AI provider rejected the request: ${err.message}`);
      if (err instanceof Anthropic.APIError)
        throw new AiError('ai_unavailable', `The AI provider failed (${err.status ?? 'network'}).`);
      throw err;
    }

    if (message.stop_reason === 'refusal')
      throw new AiError('ai_declined', 'The assistant declined this request.', 422);
    if (message.stop_reason === 'max_tokens')
      throw new AiError('ai_truncated', 'The answer was too long. Try a smaller request.', 422);

    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AiError('ai_bad_output', 'The assistant returned malformed output.');
    }
    const checked = req.schema.safeParse(parsed);
    if (!checked.success)
      throw new AiError('ai_bad_output', 'The assistant returned unexpected output.');
    return {
      data: checked.data,
      provider: this.name,
      model: message.model,
      usage: {
        inputTokens:
          message.usage.input_tokens +
          (message.usage.cache_read_input_tokens ?? 0) +
          (message.usage.cache_creation_input_tokens ?? 0),
        outputTokens: message.usage.output_tokens,
      },
    };
  }
}
