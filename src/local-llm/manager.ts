import { LOCAL_MODELS } from './registry';
import { localStaticSource, officialSource, probeModelArtifacts, type ArtifactProbeReport, type ArtifactSource, type FetchLike } from './artifacts';
import { profileBrowser } from './profiler';
import { selectModels } from './selector';
import type {
  CalibrationCheck, CalibrationReport, DeploymentProgress, DeploymentState, DeviceProfile, DeviceResources,
  LocalDeploymentSnapshot, LocalEngineMessage, LocalGenerationTerminal, LocalModelEntry, LocalModelMetrics,
  LocalPreference, LocalTaskKind, SelectionResult,
} from './types';

export interface LocalWorkerLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror?: ((event: ErrorEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export type LocalWorkerFactory = () => LocalWorkerLike;

export interface LocalGenerationCallbacks {
  readonly partial: (text: string, index: number) => void;
  readonly terminal: (terminal: LocalGenerationTerminal) => void;
}

interface PendingGeneration {
  resolve: (terminal: LocalGenerationTerminal) => void;
  readonly callbacks?: LocalGenerationCallbacks;
  chunks: number;
  timeout?: ReturnType<typeof setTimeout>;
}


const CACHE_NAMES = ['webllm/model', 'webllm/config', 'webllm/wasm'];

function defaultWorkerFactory(): LocalWorkerLike {
  return new Worker(new URL('./local-llm.worker.ts', import.meta.url), { type: 'module' });
}

function emptyMetrics(): LocalModelMetrics {
  return { downloadMs: null, loadMs: null, firstTextMs: null, generationTokensPerSecond: null, lastRequestMs: null,
    knownInputTokens: 0, knownOutputTokens: 0, cacheUsageBytes: null, errors: 0 };
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export class LocalLlmManager {
  readonly models: readonly LocalModelEntry[];
  private readonly workerFactory: LocalWorkerFactory;
  private readonly profiler: (resources: DeviceResources, models: readonly LocalModelEntry[]) => Promise<DeviceProfile>;
  private readonly fetchImpl: FetchLike;
  private readonly artifactSource: ((entry: LocalModelEntry) => ArtifactSource) | undefined;
  private readonly listeners = new Set<(snapshot: LocalDeploymentSnapshot) => void>();
  private worker: LocalWorkerLike | null = null;
  private state: DeploymentState = 'IDLE';
  private deviceProfileCache: DeviceProfile | null = null;
  private selection: SelectionResult | null = null;
  private model: LocalModelEntry | null = null;
  private progress: DeploymentProgress | null = null;
  private calibration: CalibrationReport | null = null;
  private error: string | null = null;
  private cacheCleared = false;
  private metrics: LocalModelMetrics = emptyMetrics();
  private pending = new Map<string, PendingGeneration>();
  private activeRequestId: string | null = null;
  private loadStartedAt = 0;
  private lastProgressElapsedMs: number | null = null;
  private calibrationReject: ((error: Error) => void) | null = null;
  private failureCode: string | null = null;
  private probeReport: ArtifactProbeReport | null = null;
  private cacheComplete = false;
  private stalled = false;
  private loadGeneration = 0;
  private loadAbort: AbortController | null = null;
  private stallTimer: ReturnType<typeof setInterval> | null = null;
  private cacheCheckTimer: ReturnType<typeof setTimeout> | null = null;
  private source: ArtifactSource | null = null;
  private workerCsp: { blockedHost: string | null; effectiveDirective: string } | null = null;
  private sourceOverride: ArtifactSource | null = null;
  private cacheClearResolver: (() => void) | null = null;
  private unloadResolver: (() => void) | null = null;
  private readonly measured = new Map<string, { speed?: number; quality?: number }>();

  constructor(models = LOCAL_MODELS, workerFactory: LocalWorkerFactory = defaultWorkerFactory,
    profiler: (resources: DeviceResources, models: readonly LocalModelEntry[]) => Promise<DeviceProfile> = profileBrowser,
    fetchImpl: FetchLike = (input, init) => fetch(input, init),
    artifactSource?: (entry: LocalModelEntry) => ArtifactSource) {
    this.models = models;
    this.workerFactory = workerFactory;
    this.profiler = profiler;
    this.fetchImpl = fetchImpl;
    this.artifactSource = artifactSource;
  }

  get snapshot(): LocalDeploymentSnapshot {
    return { state: this.state, model: this.model, progress: this.progress,
      calibration: this.calibration, metrics: { ...this.metrics }, error: this.error,
      failureCode: this.failureCode, probe: this.probeReport, cacheCleared: this.cacheCleared,
      cacheComplete: this.cacheComplete, stalled: this.stalled };
  }
  get deviceProfile(): DeviceProfile | null { return this.deviceProfileCache; }
  get ready(): boolean { return this.state === 'READY' && this.worker !== null; }
  get modelSelection(): SelectionResult | null { return this.selection; }

  subscribe(listener: (snapshot: LocalDeploymentSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const snapshot = this.snapshot;
    for (const listener of this.listeners) listener(snapshot);
  }

  private setState(state: DeploymentState, error: string | null = this.error): void {
    this.state = state;
    this.error = error;
    this.notify();
  }

  async profile(resources: DeviceResources, preference: LocalPreference, task: LocalTaskKind, requestedModelId?: string): Promise<SelectionResult> {
    this.setState('PROFILING');
    try {
      this.deviceProfileCache = await this.profiler(resources, this.models);
      this.selection = selectModels(this.deviceProfileCache, this.models, {
        preference, task, requestedModelId, measured: Object.fromEntries(this.measured),
      });
      this.setState('RECOMMENDED');
      return this.selection;
    } catch (error) {
      this.error = String(error instanceof Error ? error.message : error);
      this.setState('FAILED', this.error);
      throw error;
    }
  }

  /** Called only after explicit user confirmation. */
  async load(modelId: string): Promise<CalibrationReport | null> {
    if (!this.selection) throw new Error('Profile a device before choosing a model.');
    const requested = this.selection.compatible.find((item) => item.entry.modelId === modelId);
    if (!requested) throw new Error('The selected model does not satisfy the hard device constraints.');
    if (this.state === 'PROBING' || this.state === 'DOWNLOADING' || this.state === 'INITIALIZING' || this.state === 'CALIBRATING') {
      throw new Error('A local model is already loading.');
    }
    if (this.worker) await this.unload(false);
    if (this.state === 'CANCELLED') throw new Error('Local model loading was cancelled.');
    this.model = requested.entry;
    this.source = this.sourceOverride ?? (this.artifactSource ? this.artifactSource(requested.entry) : officialSource(requested.entry));
    this.progress = { fraction: 0, text: 'Checking device cache and official model artifacts…', downloadedBytes: null };
    this.error = null;
    this.failureCode = null;
    this.probeReport = null;
    this.workerCsp = null;
    this.cacheComplete = false;
    this.stalled = false;
    this.cacheCleared = false;
    this.metrics = { ...emptyMetrics(), cacheUsageBytes: this.deviceProfileCache?.storage?.usageBytes ?? null };
    this.lastProgressElapsedMs = null;
    this.loadStartedAt = performance.now();
    this.loadGeneration += 1;
    const generation = this.loadGeneration;
    this.loadAbort = new AbortController();
    this.worker = this.workerFactory();
    this.worker.onmessage = (event) => this.onWorkerMessage(event.data as any, generation);
    this.worker.onerror = () => this.failWith('GPU_INIT_FAILED', 'Worker crashed', generation);
    this.setState('PROBING');
    this.worker.postMessage({ type: 'cache-check', modelId, modelBaseUrl: this.source.modelBaseUrl, modelLibUrl: this.source.modelLibUrl });
    if (this.cacheCheckTimer) clearTimeout(this.cacheCheckTimer);
    this.cacheCheckTimer = setTimeout(() => {
      if (this.state === 'PROBING' && generation === this.loadGeneration) {
        this.failWith('NETWORK_UNREACHABLE', 'Model cache check timed out', generation);
      }
    }, 20_000);
    return new Promise<CalibrationReport | null>((resolve, reject) => {
      this.calibrationReject = reject;
      const wait = setInterval(() => {
        if (generation !== this.loadGeneration) {
          clearInterval(wait);
          reject(new Error(this.error ?? 'Local model load was superseded.'));
          return;
        }
        if (this.state === 'READY' || this.state === 'FAILED' || this.state === 'CANCELLED') {
          clearInterval(wait);
          this.calibrationReject = null;
          if (this.state === 'READY') resolve(this.calibration);
          else reject(new Error(this.error ?? 'Local model did not become ready.'));
        }
      }, 100);
    });
  }

  private async probeAndLoad(generation: number): Promise<void> {
    if (generation !== this.loadGeneration || !this.model || !this.source) return;
    try {
      const report = await probeModelArtifacts(this.fetchImpl, this.model, this.source, this.loadAbort?.signal);
      if (generation !== this.loadGeneration) return;
      this.probeReport = report;
      if (!report.ok) {
        this.failWith(report.failureCode ?? 'UNKNOWN', report.failureMessage ?? 'Model artifacts are unreachable', generation);
        return;
      }
      if (this.cacheCheckTimer) { clearTimeout(this.cacheCheckTimer); this.cacheCheckTimer = null; }
      this.progress = { fraction: 0, text: 'Artifacts reachable; waiting for explicit model download…', downloadedBytes: null };
      this.setState('DOWNLOADING');
      this.startStallTimer(generation);
      this.worker?.postMessage({ type: 'load', modelId: this.model.modelId,
        modelBaseUrl: this.source.modelBaseUrl, modelLibUrl: this.source.modelLibUrl });
    } catch (error) {
      this.failWith('NETWORK_UNREACHABLE', String(error instanceof Error ? error.message : error), generation);
    }
  }

  private startLoadAfterCache(generation: number): void {
    if (generation !== this.loadGeneration || !this.model || !this.source) return;
    if (this.cacheCheckTimer) { clearTimeout(this.cacheCheckTimer); this.cacheCheckTimer = null; }
    this.progress = { fraction: 0, text: 'Model is fully cached; initializing…', downloadedBytes: null };
    this.setState('DOWNLOADING');
    this.startStallTimer(generation);
    this.worker?.postMessage({ type: 'load', modelId: this.model.modelId,
      modelBaseUrl: this.source.modelBaseUrl, modelLibUrl: this.source.modelLibUrl });
  }

  private startStallTimer(generation: number): void {
    this.lastProgressElapsedMs = 0;
    if (this.stallTimer) clearInterval(this.stallTimer);
    this.stallTimer = setInterval(() => {
      if (generation !== this.loadGeneration || (this.state !== 'DOWNLOADING' && this.state !== 'INITIALIZING')) return;
      if (performance.now() - this.lastProgressElapsedMs! > 20_000 || this.lastProgressElapsedMs === null) {
        this.stalled = true;
        this.notify();
      }
    }, 5_000);
  }

  private clearLoadTimers(): void {
    if (this.stallTimer) { clearInterval(this.stallTimer); this.stallTimer = null; }
    if (this.cacheCheckTimer) { clearTimeout(this.cacheCheckTimer); this.cacheCheckTimer = null; }
  }

  private failWith(code: string, message: string, generation: number): void {
    if (generation !== this.loadGeneration) return;
    this.failureCode = code;
    this.error = code + ': ' + message.slice(0, 260);
    this.metrics = { ...this.metrics, errors: this.metrics.errors + 1 };
    this.clearLoadTimers();
    this.loadAbort?.abort();
    this.terminateWorker();
    this.rejectCalibration(new Error(this.error));
    this.setState('FAILED', this.error);
  }

  /** Explicit operator-hosted official files; same-origin only, never an open proxy. */
  useLocalStaticSource(baseUrl: string, modelLibUrl: string): void {
    if (!baseUrl.trim() || !modelLibUrl.trim()) throw new Error('Both local static URLs are required');
    const base = new URL(baseUrl, location.href);
    const lib = new URL(modelLibUrl, location.href);
    if (base.origin !== location.origin || lib.origin !== location.origin) {
      throw new Error('Local static model files must be same-origin');
    }
    this.sourceOverride = localStaticSource(base.href, lib.href);
  }

  useOfficialSource(): void { this.sourceOverride = null; }

  cancel(): void {
    if (this.state === 'IDLE' || this.state === 'READY' || this.state === 'FAILED' || this.state === 'CANCELLED') return;
    this.loadGeneration += 1;
    this.loadAbort?.abort();
    this.clearLoadTimers();
    this.terminateWorker();
    this.rejectCalibration(new Error('Local model loading was cancelled.'));
    this.progress = null;
    this.setState('CANCELLED', 'Local model loading was cancelled by the user.');
  }

  async unload(notify = true): Promise<void> {
    this.loadGeneration += 1;
    this.loadAbort?.abort();
    this.clearLoadTimers();
    if (!this.worker) {
      this.model = null;
      this.progress = null;
      if (notify) this.setState('IDLE', null);
      return;
    }
    // Never unload an engine under an active generation; terminating the worker
    // is the only confirmed way to stop its GPU work from this side.
    if (this.activeRequestId) {
      this.terminateWorker();
      this.progress = null;
      this.model = null;
      if (notify) this.setState('IDLE', null);
      return;
    }
    const worker = this.worker;
    this.cancelPending('Model unloaded.', 'cancelled');
    if (notify) this.setState('UNLOADING', null);
    await new Promise<void>((resolve) => {
      this.unloadResolver = resolve;
      worker.postMessage({ type: 'unload' });
      setTimeout(() => resolve(), 2_000);
    });
    this.terminateWorker();
    this.unloadResolver = null;
    this.progress = null;
    this.model = null;
    this.calibration = null;
    if (notify) this.setState('IDLE', null);
  }

  async clearCache(): Promise<boolean> {
    const worker = this.worker;
    const model = this.model;
    const source = this.source;
    if (worker && model && source) {
      worker.postMessage({ type: 'clear-cache', modelId: model.modelId, modelBaseUrl: source.modelBaseUrl, modelLibUrl: source.modelLibUrl });
      await new Promise<void>((resolve) => {
        this.cacheClearResolver = resolve;
        setTimeout(resolve, 5_000);
      });
      this.cacheClearResolver = null;
    }
    await this.unload(false);
    let cleared = true;
    if (typeof caches === 'undefined') return false;
    for (const name of CACHE_NAMES) {
      try { await caches.delete(name); } catch { cleared = false; }
    }
    this.cacheCleared = true;
    this.progress = null;
    this.model = null;
    this.setState('IDLE', cleared ? null : 'Some WebLLM caches could not be deleted.');
    return cleared;
  }

  /** Single-concurrency generation used by the AgentProvider adapter and calibration. */
  generate(messages: readonly LocalEngineMessage[], maxTokens: number, signal: AbortSignal | undefined, callbacks: LocalGenerationCallbacks): void {
    if (this.state !== 'READY' || !this.worker || !this.model) {
      callbacks.terminal({ requestId: 'unavailable', status: 'failed', inputTokens: null, outputTokens: null,
        firstTextMs: null, totalMs: 0, tokensPerSecond: null, error: 'Local model is not ready' });
      return;
    }
    if (this.activeRequestId) {
      callbacks.terminal({ requestId: 'busy', status: 'failed', inputTokens: null, outputTokens: null,
        firstTextMs: null, totalMs: 0, tokensPerSecond: null, error: 'Local model is single-concurrency' });
      return;
    }
    if (signal?.aborted) {
      callbacks.terminal({ requestId: 'aborted', status: 'cancelled', inputTokens: null, outputTokens: null,
        firstTextMs: null, totalMs: 0, tokensPerSecond: null });
      return;
    }
    const requestId = crypto.randomUUID();
    this.activeRequestId = requestId;
    const pending: PendingGeneration = { resolve: () => undefined, callbacks, chunks: 0 };
    this.pending.set(requestId, pending);
    const cancel = () => {
      this.worker?.postMessage({ type: 'cancel', requestId });
      pending.timeout = globalThis.setTimeout(() => this.cancelTimeout(requestId), 10_000);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    // Wrap resolve before posting: a worker may emit a terminal synchronously in tests.
    const terminal = pending.resolve;
    pending.resolve = (result) => {
      signal?.removeEventListener('abort', cancel);
      if (pending.timeout !== undefined) globalThis.clearTimeout(pending.timeout);
      terminal(result);
    };
    this.worker.postMessage({ type: 'generate', requestId, messages: [...messages], maxTokens, temperature: 0.2 });
  }

  private cancelTimeout(requestId: string): void {
    if (this.activeRequestId !== requestId) return;
    this.terminateWorker();
    const pending = this.pending.get(requestId);
    if (pending) {
      pending.callbacks?.terminal({ requestId, status: 'cancelled', inputTokens: null, outputTokens: null,
        firstTextMs: null, totalMs: 10_000, tokensPerSecond: null, error: 'Cancellation timed out; worker terminated' });
      pending.resolve({ requestId, status: 'cancelled', inputTokens: null, outputTokens: null, firstTextMs: null,
        totalMs: 10_000, tokensPerSecond: null, error: 'Cancellation timed out; worker terminated' });
      this.pending.delete(requestId);
    }
    this.activeRequestId = null;
    this.error = 'Generation cancel timed out; worker was terminated.';
    this.setState('FAILED', this.error);
  }

  private onWorkerMessage(message: any, generation: number): void {
    if (generation !== this.loadGeneration) return;
    if (message.type === 'csp-violation') {
      this.workerCsp = { blockedHost: typeof message.blockedHost === 'string' ? message.blockedHost.slice(0, 120) : null,
        effectiveDirective: String(message.effectiveDirective ?? '').slice(0, 80) };
      return;
    }
    if (message.type === 'cache-status') {
      if (this.state !== 'PROBING') return;
      this.cacheComplete = Boolean(message.cached);
      if (this.cacheComplete) this.startLoadAfterCache(generation);
      else void this.probeAndLoad(generation);
      return;
    }
    if (message.type === 'cache-cleared' || message.type === 'cache-error') {
      if (message.type === 'cache-error') this.error = String(message.message ?? 'Cache clear failed').slice(0, 260);
      const resolve = this.cacheClearResolver;
      this.cacheClearResolver = null;
      resolve?.();
      return;
    }
    if (message.type === 'progress') {
      const text = String(message.text ?? '').slice(0, 200);
      if (typeof message.elapsedMs === 'number' && Number.isFinite(message.elapsedMs)) this.lastProgressElapsedMs = message.elapsedMs;
      this.progress = { fraction: Math.max(0, Math.min(1, message.progress)), text, downloadedBytes: null };
      this.stalled = false;
      this.notify();
      return;
    }
    if (message.type === 'state') {
      if (message.state === 'INITIALIZING' || message.state === 'DOWNLOADING') this.setState(message.state);
      return;
    }
    if (message.type === 'loaded') {
      this.clearLoadTimers();
      this.metrics = { ...this.metrics, downloadMs: this.lastProgressElapsedMs,
        loadMs: message.loadMs ?? Math.round(performance.now() - this.loadStartedAt) };
      this.progress = { fraction: 1, text: 'Model initialized; running bounded calibration…', downloadedBytes: null };
      this.setState('CALIBRATING');
      void this.updateCacheUsage();
      void this.runCalibration(generation).then((report) => {
        if (generation !== this.loadGeneration || this.state !== 'CALIBRATING') return;
        this.calibration = report;
        this.metrics = { ...this.metrics, firstTextMs: report.medianFirstTextMs,
          generationTokensPerSecond: report.tokensPerSecond };
        if (this.model) this.measured.set(this.model.modelId, {
          speed: report.tokensPerSecond ?? undefined,
          quality: report.total ? report.passed / report.total : undefined,
        });
        this.setState('READY');
      }).catch((error) => {
        if (generation !== this.loadGeneration || this.state !== 'CALIBRATING') return;
        this.error = String(error instanceof Error ? error.message : error).slice(0, 300);
        this.metrics = { ...this.metrics, errors: this.metrics.errors + 1 };
        this.setState('READY');
      });
      return;
    }
    if (message.type === 'load-error') {
      let code = classifyFailure(message.message);
      let detail = String(message.message ?? '').slice(0, 260);
      if (this.workerCsp) {
        code = 'CSP_BLOCKED';
        detail = 'CSP blocked worker fetch'
          + (this.workerCsp.blockedHost ? ' at ' + this.workerCsp.blockedHost : '')
          + (this.workerCsp.effectiveDirective ? ' (' + this.workerCsp.effectiveDirective + ')' : '')
          + ' · ' + detail;
      }
      this.failWith(code, detail, generation);
      return;
    }
    if (message.type === 'chunk') {
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      pending.chunks += 1;
      pending.callbacks?.partial(message.text.slice(0, 4096), pending.chunks - 1);
      return;
    }
    if (message.type === 'terminal') {
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      this.pending.delete(message.requestId);
      if (this.activeRequestId === message.requestId) this.activeRequestId = null;
      this.metrics = {
        ...this.metrics,
        lastRequestMs: message.totalMs,
        firstTextMs: message.firstTextMs ?? this.metrics.firstTextMs,
        generationTokensPerSecond: message.tokensPerSecond ?? this.metrics.generationTokensPerSecond,
        knownInputTokens: this.metrics.knownInputTokens + (message.inputTokens ?? 0),
        knownOutputTokens: this.metrics.knownOutputTokens + (message.outputTokens ?? 0),
        errors: this.metrics.errors + (message.status === 'failed' ? 1 : 0),
      };
      pending.callbacks?.terminal(message);
      pending.resolve(message);
    }
    if (message.type === 'unloaded' && this.unloadResolver) {
      const resolve = this.unloadResolver;
      this.unloadResolver = null;
      resolve();
    }
  }

  private async runCalibration(generation: number): Promise<CalibrationReport> {
    const checks: CalibrationCheck[] = [];
    const prompts = [
      { id: 'zh', language: 'zh' as const, prompt: '只回答两个字：天空通常是什么颜色？', pass: (text: string) => /蓝/.test(text) },
      { id: 'en', language: 'en' as const, prompt: 'Answer with one word: what color is the sky?', pass: (text: string) => /blue/i.test(text) },
      { id: 'event-summary', language: 'structured' as const,
        prompt: 'Summarize in one short sentence. Structured event: OBJECT_TEMPORARILY_LOST for person at 12:00. Do not claim physical removal.',
        pass: (text: string) => /lost|temporar|occlu/i.test(text) && !/physically removed/i.test(text) },
      { id: 'expiry', language: 'structured' as const,
        prompt: 'An object is marked OBJECT_EXPIRED. Is that proof it was physically removed? Answer only no or yes.',
        pass: (text: string) => /^\s*no\b/i.test(text) },
      { id: 'decision', language: 'structured' as const,
        prompt: 'Return only compact JSON with keys action and target for: person track-1 moved inside region.',
        pass: (text: string) => /"action"\s*:/.test(text) && /"target"\s*:/.test(text) },
    ];
    for (const prompt of prompts) {
      if (generation !== this.loadGeneration || this.state !== 'CALIBRATING') throw new Error('Calibration was superseded by unload or cancel');
      const result = await this.generateInternal([{ role: 'user', content: prompt.prompt }], 48);
      const pass = result.status === 'completed' && prompt.pass(result.text);
      checks.push({ id: prompt.id, language: prompt.language, prompt: prompt.prompt,
        expected: prompt.id === 'expiry' ? 'no' : prompt.id === 'zh' ? 'blue' : prompt.id === 'en' ? 'blue' : 'structured answer',
        output: result.text.slice(0, 500), passed: pass, latencyMs: Math.round(result.terminal.totalMs),
        firstTextMs: result.terminal.firstTextMs, tokens: result.terminal.outputTokens });
      if (result.status === 'failed') break;
    }
    const first = checks.map((check) => check.firstTextMs).filter((value): value is number => value !== null);
    const totals = checks.map((check) => check.tokens).filter((value): value is number => value !== null);
    const durations = checks.map((check) => check.latencyMs);
    return {
      verified: checks.length === 5 && checks.every((check) => check.passed),
      checks, passed: checks.filter((check) => check.passed).length, total: 5,
      medianFirstTextMs: median(first),
      tokensPerSecond: totals.length && durations.length
        ? +(totals.reduce((a, b) => a + b, 0) / Math.max(1, durations.reduce((a, b) => a + b, 0) / 1000)).toFixed(2)
        : null,
      completedAtMs: performance.now(),
      failureReason: checks.length === 5 ? undefined : 'Calibration stopped after a failed request',
    };
  }

  private generateInternal(messages: readonly LocalEngineMessage[], maxTokens: number): Promise<{ text: string; terminal: LocalGenerationTerminal; status: string }> {
    return new Promise((resolve, reject) => {
      let text = '';
      const requestId = crypto.randomUUID();
      this.activeRequestId = requestId;
      const pending: PendingGeneration = {
        resolve: (terminal) => resolve({ text, terminal, status: terminal.status }),
        callbacks: { partial: (chunk) => { text += chunk; }, terminal: () => undefined },
        chunks: 0,
      };
      this.pending.set(requestId, pending);
      const timeout = globalThis.setTimeout(() => {
        this.pending.delete(requestId);
        this.activeRequestId = null;
        reject(new Error('Calibration request timed out'));
      }, 60_000);
      const finish = pending.resolve;
      pending.resolve = (terminal) => {
        globalThis.clearTimeout(timeout);
        finish(terminal);
      };
      this.worker?.postMessage({ type: 'generate', requestId, messages: [...messages], maxTokens, temperature: 0 });
    });
  }

  private cancelPending(reason: string, status: 'cancelled'): void {
    for (const [requestId, pending] of this.pending) {
      pending.callbacks?.terminal({ requestId, status, inputTokens: null, outputTokens: null, firstTextMs: null,
        totalMs: 0, tokensPerSecond: null, error: reason });
      pending.resolve({ requestId, status, inputTokens: null, outputTokens: null, firstTextMs: null, totalMs: 0,
        tokensPerSecond: null, error: reason });
    }
    this.pending.clear();
    this.activeRequestId = null;
  }

  private async updateCacheUsage(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return;
    try {
      const estimate = await navigator.storage.estimate();
      this.metrics = { ...this.metrics, cacheUsageBytes: estimate.usage ?? null };
      this.notify();
    } catch { /* unavailable */ }
  }

  private rejectCalibration(error: Error): void {
    const reject = this.calibrationReject;
    this.calibrationReject = null;
    reject?.(error);
  }

  private terminateWorker(): void {
    const worker = this.worker;
    this.worker = null;
    if (worker) worker.onmessage = null;
    try { worker?.terminate(); } catch { /* best-effort */ }
    this.cancelPending('Worker terminated.', 'cancelled');
  }
}

function classifyFailure(message: string): string {
  const text = message.toLowerCase();
  if (/out of memory|oom|exceeds.*memory/.test(text)) return 'GPU_OOM';
  if (/quota|storage|disk full|no space/.test(text)) return 'STORAGE_ERROR';
  if (/device lost|device.*lost/.test(text)) return 'GPU_INIT_FAILED';
  if (/content security policy|csp/.test(text)) return 'CSP_BLOCKED';
  if (/fetch|network|timed out|connection|failed to fetch|cors/.test(text)) return 'NETWORK_UNREACHABLE';
  if (/webgpu|adapter|shader|wgpu|wasm/.test(text)) return 'GPU_INIT_FAILED';
  return 'MODEL_INIT_FAILED';
}
