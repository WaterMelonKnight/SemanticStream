import type { AgentProvider } from '../agent/provider';
import type { InferenceProvider, InferenceTask, ProviderTerminal } from '../inference/types';
import type { LocalLlmManager } from './manager';
import type { LocalModelEntry } from './types';

export class LocalInferenceProvider implements InferenceProvider {
  constructor(private readonly manager: LocalLlmManager) {}

  start(task: InferenceTask, signal: AbortSignal, callbacks: Parameters<InferenceProvider['start']>[2]): void {
    if (signal.aborted) {
      callbacks.terminal({ status: 'cancelled', tokens: 0 });
      return;
    }
    if (!this.manager.ready) {
      callbacks.terminal({ status: 'failed', tokens: 0, reason: 'Local model is not ready' });
      return;
    }
    const id = 'local-' + crypto.randomUUID();
    callbacks.requested?.(id);
    callbacks.dispatched?.(id);
    this.manager.generate(
      task.context.messages.map((message) => ({ role: message.role, content: message.content })),
      Math.max(1, Math.min(task.tokenLimit, 384)),
      signal,
      {
        partial: (text, index) => {
          callbacks.partial({ index, text, providerRequestId: id });
        },
        terminal: (terminal) => {
          const receipt: ProviderTerminal = {
            status: terminal.status,
            tokens: terminal.outputTokens,
            ...(terminal.inputTokens !== null && terminal.outputTokens !== null
              ? { usage: { inputTokens: terminal.inputTokens, outputTokens: terminal.outputTokens } } : {}),
            providerRequestId: id,
            upstreamElapsedMs: terminal.totalMs,
            ...(terminal.error ? { reason: terminal.error.slice(0, 120) } : {}),
          };
          callbacks.terminal(receipt);
        },
      },
    );
    callbacks.dispatched?.(id);
  }
}

export function createLocalAgentProvider(manager: LocalLlmManager, model: LocalModelEntry): AgentProvider {
  return {
    adapter: new LocalInferenceProvider(manager),
    capabilities: {
      modelId: model.modelId,
      executionLocation: 'browser',
      supportsText: true,
      supportsVision: false,
      supportsStreaming: true,
      supportsCancellation: true,
      maxConcurrency: 1,
      usageReporting: 'reported-or-unknown',
      readiness: 'ready',
    },
    limits: {
      slots: 1, queue: 2, totalTokens: 8_192, tokensPerTask: 384, inputTokensPerTask: 1_536,
      transport: { windowMs: 5_000, maxFrames: 16, maxBytes: 96_000 },
    },
    source: 'real',
    deadlineMs: 90_000,
  };
}
