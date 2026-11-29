import { validTokenCount } from '../inference/types';
import type { ChatMessage, ProviderTerminal, TokenUsage } from '../inference/types';
import { readLines } from '../inference/wire';

export type ProviderProfile = 'deepseek' | 'openai' | 'glm';

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function tokenUsage(value: unknown): TokenUsage | undefined {
  const usage = object(value);
  if (!usage) return;
  const { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: total } = usage;
  if (validTokenCount(inputTokens) && validTokenCount(outputTokens)
    && validTokenCount(total) && total === inputTokens + outputTokens) return { inputTokens, outputTokens };
}

async function* events(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const data: string[] = [];
  let size = 0;
  for await (const line of readLines(stream)) {
    if (!line) {
      if (data.length) yield data.join('\n');
      data.length = 0;
      size = 0;
    } else if (line.startsWith('data:') || line === 'data') {
      const value = line.slice(5).replace(/^ /, '');
      size += value.length + 1;
      if (size > 131_072) throw new Error('SSE event limit exceeded');
      data.push(value);
    }
  }
}

export function compatibleRequest(
  profile: ProviderProfile, model: string, messages: readonly ChatMessage[], outputLimit: number,
) {
  return {
    model,
    messages: [{
      role: 'system',
      content: 'You are a concise system monitoring assistant. You receive text, local detector/tracker metadata and synthetic events. '
        + 'Camera, video and pixels are unavailable to you. Track expiry does not establish removal. State uncertainty and avoid claiming external actions.',
    }, ...messages],
    stream: true,
    ...(profile === 'glm'
      ? { max_tokens: outputLimit, thinking: { type: 'disabled' }, stream_options: { chunk_include_usage: true } }
      : profile === 'deepseek'
        ? { stream_options: { include_usage: true }, max_tokens: outputLimit, thinking: { type: 'disabled' } }
        : { stream_options: { include_usage: true }, max_completion_tokens: outputLimit }),
  };
}

export async function readCompletion(
  stream: ReadableStream<Uint8Array>, profile: ProviderProfile, partial: (text: string, id: string) => void,
): Promise<ProviderTerminal> {
  let id: string | undefined;
  let finish: string | undefined;
  let usage: TokenUsage | undefined;
  let finalUsage: TokenUsage | undefined;
  let sawUsage = false;
  for await (const data of events(stream)) {
    if (data === '[DONE]') {
      if (!finish || !id) throw new Error('Completion marker without final choice');
      const receiptUsage = profile === 'glm' ? finalUsage : usage;
      return {
        status: finish === 'stop' ? 'completed' : 'failed',
        reason: finish === 'stop' ? undefined : 'Upstream finished without a complete answer',
        tokens: receiptUsage ? receiptUsage.inputTokens + receiptUsage.outputTokens : null,
        usage: receiptUsage,
        providerRequestId: id,
      };
    }
    const chunk = object(JSON.parse(data));
    if (!chunk || chunk.error || typeof chunk.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(chunk.id)
      || (id && chunk.id !== id) || !Array.isArray(chunk.choices)) throw new Error('Invalid completion chunk');
    id = chunk.id;
    // GLM returns cumulative usage (not per-chunk increments); retain the latest value.
    const chunkUsage = tokenUsage(chunk.usage);
    if (chunkUsage) {
      usage = chunkUsage;
      if (finish) finalUsage = chunkUsage;
    }
    if (chunk.choices.length === 0) {
      if (profile === 'openai' && finish && !sawUsage) { sawUsage = true; continue; }
      if (profile === 'glm' && (finalUsage || usage)) continue;
      throw new Error('Unexpected completion choice');
    }
    const choice = object(chunk.choices[0]);
    if (finish || chunk.choices.length !== 1 || !choice || choice.index !== 0) throw new Error('Unexpected completion choice');
    const delta = object(choice.delta);
    const content = delta?.content;
    if (content !== undefined && content !== null && typeof content !== 'string') throw new Error('Invalid text delta');
    if (typeof content === 'string' && content) partial(content, id);
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
      finish = choice.finish_reason;
      if (profile === 'deepseek') usage = tokenUsage(chunk.usage) ?? usage;
      if (profile === 'glm' && chunkUsage) finalUsage = chunkUsage;
    }
  }
  throw new Error('Upstream closed before completion marker');
}
