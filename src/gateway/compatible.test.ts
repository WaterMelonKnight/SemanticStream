import { expect, it } from 'vitest';
import { readCompletion } from './compatible';

function stream(data: string) {
  const bytes = new TextEncoder().encode(data);
  // Exercise delimiters, emoji and JSON fragments split across byte chunks.
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
}

it('decodes fragmented UTF-8 deltas and treats inconsistent usage as unknown', async () => {
  const partials: string[] = [];
  const data = ': keep-alive\r\n\r\n'
    + 'data: {"id":"a","choices":[{"index":0,"delta":{"content":"π🍉"}}]}\r\n\r\n'
    + 'data: {"id":"a","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],'
    + '"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":4}}\r\n\r\n'
    + 'data: [DONE]\r\n\r\n';
  const final = await readCompletion(stream(data), 'deepseek', (text) => { partials.push(text); });
  expect(partials).toEqual(['π🍉']);
  expect(final).toMatchObject({ status: 'completed', tokens: null, providerRequestId: 'a' });
});

it('refuses to attest a final choice received under a different upstream ID', async () => {
  const data = 'data: {"id":"a","choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n'
    + 'data: {"id":"b","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
    + 'data: [DONE]\n\n';
  await expect(readCompletion(stream(data), 'deepseek', () => {})).rejects.toThrow('Invalid completion chunk');
});

it('uses the latest cumulative GLM usage and never exposes reasoning_content as answer text', async () => {
  const partials: string[] = [];
  const data = 'data: {"id":"glm-1","choices":[{"index":0,"delta":{"reasoning_content":"hidden"}}],'
    + '"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n'
    + 'data: {"id":"glm-1","choices":[{"index":0,"delta":{"content":"可见"}}],'
    + '"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}\n\n'
    + 'data: {"id":"glm-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],'
    + '"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n'
    + 'data: [DONE]\n\n';
  const final = await readCompletion(stream(data), 'glm', (text) => { partials.push(text); });
  expect(partials).toEqual(['可见']);
  expect(final).toMatchObject({ status: 'completed', tokens: 15,
    usage: { inputTokens: 10, outputTokens: 5 }, providerRequestId: 'glm-1' });
});

it('does not treat a GLM length finish as completed', async () => {
  const data = 'data: {"id":"glm-2","choices":[{"index":0,"delta":{"content":"truncated"},"finish_reason":"length"}],'
    + '"usage":{"prompt_tokens":5,"completion_tokens":4,"total_tokens":9}}\n\ndata: [DONE]\n\n';
  const final = await readCompletion(stream(data), 'glm', () => {});
  expect(final).toMatchObject({ status: 'failed', tokens: 9 });
});

it('requires the GLM DONE marker even after a finish chunk', async () => {
  const data = 'data: {"id":"glm-3","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],'
    + '"usage":{"prompt_tokens":5,"completion_tokens":4,"total_tokens":9}}\n\n';
  await expect(readCompletion(stream(data), 'glm', () => {})).rejects.toThrow('completion marker');
});

it('keeps GLM usage unknown when only pre-finish cumulative usage was observed', async () => {
  const data = 'data: {"id":"glm-4","choices":[{"index":0,"delta":{"content":"ok"}}],'
    + '"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n'
    + 'data: {"id":"glm-4","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
    + 'data: [DONE]\n\n';
  const final = await readCompletion(stream(data), 'glm', () => {});
  expect(final).toMatchObject({ status: 'completed', tokens: null, usage: undefined });
});
