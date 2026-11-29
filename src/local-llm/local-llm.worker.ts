import { CreateMLCEngine, deleteModelAllInfoInCache, hasModelInCache, prebuiltAppConfig, type AppConfig, type MLCEngine } from '@mlc-ai/web-llm';
import type { LocalEngineMessage } from './types';

interface LoadMessage { type: 'load'; modelId: string; modelBaseUrl: string; modelLibUrl: string }
interface CacheCheckMessage { type: 'cache-check'; modelId: string; modelBaseUrl: string; modelLibUrl: string }
interface ClearCacheMessage { type: 'clear-cache'; modelId: string; modelBaseUrl: string; modelLibUrl: string }
interface GenerateMessage { type: 'generate'; requestId: string; messages: LocalEngineMessage[]; maxTokens: number; temperature: number }
interface CancelMessage { type: 'cancel'; requestId: string }
interface UnloadMessage { type: 'unload' }
type Incoming = LoadMessage | CacheCheckMessage | ClearCacheMessage | GenerateMessage | CancelMessage | UnloadMessage;

const scope = self as unknown as DedicatedWorkerGlobalScope;
let engine: MLCEngine | null = null;
let loadedModelId: string | null = null;
let activeRequestId: string | null = null;
let interrupted = false;

function post(message: unknown): void { scope.postMessage(message); }

scope.addEventListener('securitypolicyviolation', (event) => {
  const csp = event as SecurityPolicyViolationEvent;
  let blockedHost: string | null = null;
  try { blockedHost = csp.blockedURI ? new URL(csp.blockedURI).hostname : null; } catch { /* non-URL */ }
  post({ type: 'csp-violation', artifactId: 'worker-fetch', blockedHost,
    effectiveDirective: String(csp.effectiveDirective ?? '').slice(0, 80) });
});

function appConfigFor(modelId: string, modelBaseUrl: string, modelLibUrl: string): AppConfig {
  const record = prebuiltAppConfig.model_list.find((item) => item.model_id === modelId);
  const model = record ? { ...record, model: modelBaseUrl, model_lib: modelLibUrl }
    : { model: modelBaseUrl, model_id: modelId, model_lib: modelLibUrl };
  return { ...prebuiltAppConfig, model_list: [model] };
}

async function load(modelId: string, modelBaseUrl: string, modelLibUrl: string): Promise<void> {
  const appConfig = appConfigFor(modelId, modelBaseUrl, modelLibUrl);
  if (engine && loadedModelId === modelId) {
    post({ type: 'loaded', modelId });
    return;
  }
  if (engine) await unload();
  const startedAt = performance.now();
  try {
    post({ type: 'state', state: 'DOWNLOADING' });
    engine = await CreateMLCEngine(modelId, {
      appConfig,
      initProgressCallback: (progress) => {
        post({ type: 'progress', progress: Math.max(0, Math.min(1, progress.progress)), text: progress.text,
          elapsedMs: Math.round(performance.now() - startedAt) });
        if (progress.progress >= 0.98 || /loading model|loading.*finish/i.test(progress.text)) {
          post({ type: 'state', state: 'INITIALIZING' });
        }
      },
    });
    loadedModelId = modelId;
    post({ type: 'loaded', modelId, loadMs: Math.round(performance.now() - startedAt) });
  } catch (error) {
    try { await engine?.unload(); } catch { /* ignore */ }
    engine = null;
    loadedModelId = null;
    post({ type: 'load-error', message: String(error instanceof Error ? error.message : error).slice(0, 300) });
  }
}

async function unload(): Promise<void> {
  const engineToUnload = engine;
  engine = null;
  loadedModelId = null;
  activeRequestId = null;
  try { await engineToUnload?.unload(); } catch { /* best-effort */ }
  post({ type: 'unloaded' });
}

async function generate(message: GenerateMessage): Promise<void> {
  if (!engine || !loadedModelId) {
    post({ type: 'terminal', requestId: message.requestId, status: 'failed', inputTokens: null, outputTokens: null,
      firstTextMs: null, totalMs: 0, tokensPerSecond: null, error: 'Model is not loaded' });
    return;
  }
  if (activeRequestId) {
    post({ type: 'terminal', requestId: message.requestId, status: 'failed', inputTokens: null, outputTokens: null,
      firstTextMs: null, totalMs: 0, tokensPerSecond: null, error: 'Local model is single-concurrency' });
    return;
  }
  activeRequestId = message.requestId;
  interrupted = false;
  const startedAt = performance.now();
  let firstTextAt: number | null = null;
  let text = '';
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  let status: 'completed' | 'failed' | 'cancelled' = 'completed';
  let error: string | undefined;
  const hardStop = setTimeout(() => {
    if (!activeRequestId) return;
    interrupted = true;
    // If interruptGenerate does not resolve generation, unload the engine to stop GPU work.
    void engine?.interruptGenerate().catch(() => undefined);
  }, 8_000);
  try {
    const stream = await engine.chat.completions.create({
      messages: message.messages.map((item) => ({ role: item.role, content: item.content })),
      stream: true, max_tokens: message.maxTokens, temperature: message.temperature,
    });
    for await (const chunk of stream) {
      if (interrupted) { status = 'cancelled'; break; }
      const delta = chunk.choices[0]?.delta?.content;
      if (typeof delta === 'string' && delta) {
        if (firstTextAt === null) firstTextAt = performance.now();
        text += delta;
        post({ type: 'chunk', requestId: message.requestId, text: delta });
      }
      if (chunk.usage) usage = chunk.usage;
    }
  } catch (caught) {
    if (interrupted) status = 'cancelled';
    else { status = 'failed'; error = String(caught instanceof Error ? caught.message : caught).slice(0, 300); }
  } finally {
    clearTimeout(hardStop);
    const endedAt = performance.now();
    activeRequestId = null;
    const outputTokens = usage?.completion_tokens ?? null;
    const inputTokens = usage?.prompt_tokens ?? null;
    const seconds = Math.max(0.001, (endedAt - startedAt) / 1000);
    post({ type: 'terminal', requestId: message.requestId, status, inputTokens, outputTokens,
      firstTextMs: firstTextAt === null ? null : Math.round(firstTextAt - startedAt),
      totalMs: Math.round(endedAt - startedAt),
      tokensPerSecond: outputTokens !== null ? +(outputTokens / seconds).toFixed(2) : null,
      error });
  }
}

scope.onmessage = (event: MessageEvent<Incoming>) => {
  const message = event.data;
  if (message.type === 'load') void load(message.modelId, message.modelBaseUrl, message.modelLibUrl);
  else if (message.type === 'cache-check') {
    const appConfig = appConfigFor(message.modelId, message.modelBaseUrl, message.modelLibUrl);
    void hasModelInCache(message.modelId, appConfig).then((cached) => post({ type: 'cache-status', modelId: message.modelId, cached }))
      .catch(() => post({ type: 'cache-status', modelId: message.modelId, cached: false }));
  } else if (message.type === 'clear-cache') {
    const appConfig = appConfigFor(message.modelId, message.modelBaseUrl, message.modelLibUrl);
    void deleteModelAllInfoInCache(message.modelId, appConfig).then(() => post({ type: 'cache-cleared', modelId: message.modelId }))
      .catch((error) => post({ type: 'cache-error', message: String(error).slice(0, 240) }));
  }
  else if (message.type === 'generate') void generate(message);
  else if (message.type === 'cancel') {
    if (activeRequestId !== message.requestId) return;
    interrupted = true;
    void engine?.interruptGenerate().catch(() => undefined);
    // If generation does not terminate, the 8 s hard stop requests another interrupt; the
    // manager still keeps the single logical slot until a terminal arrives.
  } else if (message.type === 'unload') void unload();
};

post({ type: 'worker-ready' });
