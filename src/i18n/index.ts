import { zhCN, type MessageKey } from './catalog';

export type Locale = 'en' | 'zh-CN';
export type { MessageKey };
export const en: Readonly<Record<MessageKey, string>> = Object.freeze(
  Object.fromEntries(Object.keys(zhCN).map((key) => [key, key])) as Record<MessageKey, string>,
);

const STORAGE_KEY = 'semanticstream.locale';
const listeners = new Set<(locale: Locale) => void>();
const sources = new WeakMap<Node, string>();
const emittedText = new WeakMap<Node, string>();
const emittedAttrs = new WeakMap<Element, Map<string, string>>();
let locale: Locale = 'en';
let observer: MutationObserver | null = null;
let applying = false;

function interpolate(template: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => key in params ? String(params[key]) : match);
}

export function currentLocale(): Locale { return locale; }
export function t(key: MessageKey, params?: Readonly<Record<string, string | number>>): string {
  return interpolate(locale === 'zh-CN' ? zhCN[key] : en[key], params);
}
export function onLocaleChange(listener: (next: Locale) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

/** The only persisted preference is the locale; no UI/session data is stored. */
export function preferredLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch { /* storage can be disabled */ }
  const languages = typeof navigator === 'undefined' ? [] : [navigator.language, ...(navigator.languages ?? [])];
  return languages.some((item) => /^zh(?:-|$)/i.test(item)) ? 'zh-CN' : 'en';
}

export function setLocale(next: Locale, persist = true): void {
  if (next !== 'en' && next !== 'zh-CN') return;
  locale = next;
  if (persist) {
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* preference remains in memory */ }
  }
  applyDocument();
  for (const listener of listeners) listener(locale);
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'PRE', 'CODE', 'KBD', 'SAMP']);
const SKIP_SELECTORS = '#answers, .output, [data-i18n-ignore]';

function shouldSkip(node: Node): boolean {
  for (let current: Node | null = node; current; current = current.parentNode) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      const element = current as Element;
      if (SKIP_TAGS.has(element.tagName)) return true;
      if (element.matches(SKIP_SELECTORS)) return true;
    }
  }
  return false;
}

const reverseZh = new Map<string, MessageKey>();
for (const key of Object.keys(zhCN) as MessageKey[]) {
  const value = zhCN[key];
  if (!reverseZh.has(value)) reverseZh.set(value, key);
}
const lookupEn = new Map<string, MessageKey>(Object.keys(zhCN).map((key) => [key, key as MessageKey]));

function exactKey(text: string): MessageKey | undefined {
  return lookupEn.get(text) ?? reverseZh.get(text);
}

function translateSource(source: string): string {
  const exact = exactKey(source);
  if (exact) return locale === 'zh-CN' ? zhCN[exact] : en[exact];
  if (locale === 'en') return source;
  return translateDynamic(source);
}

function translateNode(node: Text): void {
  if (shouldSkip(node)) return;
  const original = sources.get(node);
  const current = node.data;
  const trimmed = current.trim();
  if (!trimmed) return;
  let source = original;
  if (!source) {
    // Initial English text is the source. If a node is already Chinese, it is
    // left alone until a proper English source exists.
    source = exactKey(trimmed) ? trimmed : current;
    sources.set(node, source);
  }
  const translated = translateSource(source.trim());
  if (!translated) return;
  const leading = current.match(/^\s*/)?.[0] ?? '';
  const trailing = current.match(/\s*$/)?.[0] ?? '';
  const next = leading + translated + trailing;
  if (next !== current) {
    node.data = next;
    emittedText.set(node, next);
  }
}

function translateAttribute(element: Element, name: string): void {
  if (shouldSkip(element)) return;
  const current = element.getAttribute(name);
  if (!current) return;
  const sourceKey = 'data-i18n-source-' + name;
  const source = element.getAttribute(sourceKey) ?? current;
  if (!element.hasAttribute(sourceKey)) element.setAttribute(sourceKey, source);
  const translated = translateSource(source.trim());
  if (translated && translated !== source.trim()) {
    element.setAttribute(name, translated);
    const map = emittedAttrs.get(element) ?? new Map<string, string>();
    map.set(name, translated);
    emittedAttrs.set(element, map);
  }
}

function walk(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) { translateNode(root as Text); return; }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
  const element = root as Element;
  if (element.nodeType === Node.ELEMENT_NODE && shouldSkip(element)) return;
  if (element.nodeType === Node.ELEMENT_NODE) {
    for (const name of ['aria-label', 'placeholder', 'title']) if (element.hasAttribute(name)) translateAttribute(element, name);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) translateNode(node);
}

function applyDocument(): void {
  if (typeof document === 'undefined') return;
  applying = true;
  try {
    document.documentElement.lang = locale;
    const titleSource = sources.get(document.documentElement) ?? document.title;
    if (!sources.has(document.documentElement)) sources.set(document.documentElement, document.title);
    document.title = translateSource(titleSource);
    walk(document.body);
    for (const element of document.body.querySelectorAll('[aria-label], [placeholder], [title]')) {
      for (const name of ['aria-label', 'placeholder', 'title']) if (element.hasAttribute(name)) translateAttribute(element, name);
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-locale]')) {
      const active = button.dataset.locale === locale;
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('active', active);
    }
  } finally { applying = false; }
}

function installSwitch(): void {
  if (document.querySelector('.i18n-switch')) return;
  const header = document.querySelector('header');
  if (!header) return;
  const group = document.createElement('div');
  group.className = 'i18n-switch';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Language');
  for (const [value, label] of [['zh-CN', '中文'], ['en', 'English']] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.locale = value;
    button.textContent = label;
    button.setAttribute('aria-pressed', String(locale === value));
    button.addEventListener('click', () => setLocale(value));
    group.append(button);
  }
  header.append(group);
}

function installObserver(): void {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver((records) => {
    if (applying) return;
    applying = true;
    try {
      for (const record of records) {
        if (record.type === 'characterData') {
          if (emittedText.get(record.target) === record.target.textContent) continue;
          sources.set(record.target, record.target.textContent ?? '');
          translateNode(record.target as Text);
        } else if (record.type === 'attributes' && record.attributeName && record.target.nodeType === Node.ELEMENT_NODE) {
          const name = record.attributeName;
          if (name === 'aria-label' || name === 'placeholder' || name === 'title') {
            const emitted = emittedAttrs.get(record.target as Element)?.get(name);
            if (emitted === (record.target as Element).getAttribute(name)) continue;
            (record.target as Element).removeAttribute('data-i18n-source-' + name);
            translateAttribute(record.target as Element, name);
          }
        } else {
          for (const node of record.addedNodes) walk(node);
        }
      }
    } finally { applying = false; }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['aria-label', 'placeholder', 'title'] });
}

let initialized = false;
export function initI18n(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;
  locale = preferredLocale();
  installSwitch();
  applyDocument();
  installObserver();
}

export function translateText(source: string): string {
  return translateSource(source);
}

/**
 * Dynamic strings that carry numbers/statuses. These are generic display
 * transformations only; raw IDs, URLs, model output and user input stay intact.
 */

const TERMS_ZH: readonly [string, string][] = [
  ['Wait for a more informative or less repetitive frame.', '等待更具信息量或重复更少的帧。'],
  ['Priority, then earliest deadline', '优先级，然后最早截止时间'],
  ['First text received', '已收到首段文本'],
  ['first-frame', '首帧'],
  ['Visual filter: policy', '视觉过滤：策略'],
  ['latest proposal: WAIT', '最新建议：等待'],
  ['No completed phases.', '没有已完成阶段。'],
  ['Held-out scenes', '留出场景'],
  ['held-out scenes', '留出场景'],
  ['submitted', '已提交'],
  ['drops', '丢弃'],
  ['stale', '过期'],
  ['visibility', '可见性'],
  ['long tasks', '长任务'],
  ['telemetry', '遥测'],
  ['events', '事件'],
  ['series', '序列'],
  ['triggers', '触发'],
  ['start', '开始'],
  ['sampling + retrieval', '采样 + 检索'],
  ['first text', '首段文本'],
  ['event→effective', '事件→有效'],
  ['known', '已知'],
  ['stale blocked', '过期阻塞'],
  ['blocked', '阻塞'],
  ['reasons', '原因'],
  ['not yet fetched', '尚未获取'],
  ['is not zero', '不为零'],
  ['Mock provider · local simulation', 'Mock Provider · 本地模拟'],
  ['perception is a separate runtime', '感知是独立运行时'],
  ['fps 5s', 'fps / 5 秒'],
  ['submitted/completed', '已提交/已完成'],
  ['slots', '槽位'],
  ['slot(s)', '槽位'],
  ['Queue', '队列'],
  ['queue', '队列'],
  ['Held-out', '留出'],
  ['held-out', '留出'],
  ['Mock tokens', 'Mock Token'],
  ['Advisory preview · rule-based', '建议预览 · 基于规则'],
  ['first-text', '首段文本'],
  ['Visual filter', '视觉过滤'],
  ['latest proposal', '最新建议'],
  ['Selected by', '选择依据'],
  ['retained', '保留'],
  ['evictions', '驱逐'],
  ['not ready', '未就绪'],
  ['not 就绪', '未就绪'],
  ['cumulative', '累计'],
  ['none', '无'],
  ['receipts', '回执'],
  ['invalidated', '已失效'],
  ['rejected', '已拒绝'],
  ['expired', '已过期'],
  ['Failures', '失败'],
  ['Failure', '失败'],
  ['Image evidence stays local', '图像证据留在本地'],
  ['browser-local LLM integration reserved for Phase 4I-L', '浏览器本地 LLM 集成保留至 Phase 4I-L'],
  ['cancellation requests supported', '支持取消请求'],
  ['model downloads only after opt-in', '仅在用户选择后下载模型'],
  ['Supported Gateway address', '支持的 Gateway 地址'],
  ['Model load failed. The source and UI remain usable; retry with the button.', '模型加载失败。输入源与界面仍可用；请用按钮重试。'],
  ['The source preview is unaffected.', '输入源预览不受影响。'],
  ['Detection is off. The source preview is unaffected.', '检测已关闭，输入源预览不受影响。'],
  ['Detection paused while the page is hidden.', '页面隐藏时检测已暂停。'],
  ['Detection timed out; disabling the worker.', '检测超时，正在禁用 Worker。'],
  ['Detection stopped after a worker error. The source preview is still live.', 'Worker 错误后检测已停止，输入源预览仍可用。'],
  ['Enable the model to start structured observations.', '启用模型以开始结构化观察。'],
  ['No observations yet.', '尚无观察。'],
  ['No semantic events yet.', '尚无语义事件。'],
  ['Selected track is no longer in the bounded index.', '所选跟踪已不在有界索引中。'],
  ['Select a track row to inspect its bounded history and evidence status.', '选择跟踪行以检查其有界历史与证据状态。'],
  ['Pixel sampler selected a candidate.', '像素采样器选择了候选。'],
  ['Authorized partial', '已授权片段'],
  ['Awaiting visual decision', '等待视觉决策'],
  ['Awaiting dispatch', '等待派发'],
  ['Frame callback', '帧回调'],
  ['No cached frames', '无缓存帧'],
  ['No active visual source', '无活动视觉源'],
  ['Request a frame from the timeline first.', '请先从时间线请求一帧。'],
  ['Could not evaluate task observation.', '无法评估任务观察。'],
  ['Camera permission denied', '摄像头权限被拒绝'],
  ['Camera could not start.', '摄像头无法启动。'],
  ['Camera stopped.', '摄像头已停止。'],
  ['Video could not start', '视频无法启动'],
  ['Scene could not start', '场景无法启动'],
  ['Canvas 2D is unavailable.', 'Canvas 2D 不可用。'],
  ['This experiment needs WebAssembly, a Worker, and Canvas ImageData. The source preview still works.', '本实验需要 WebAssembly、Worker 和 Canvas ImageData。输入源预览仍可用。'],
  ['Model ready. Start a source or wait for the current one.', '模型已就绪。启动输入源或等待当前输入。'],
  ['Model load failed; detection is disabled. The source still works.', '模型加载失败；检测已禁用。输入源仍可用。'],
  ['Detection batches', '检测批次'],
  ['Unknown', '未知'],
  ['Running fixed and adaptive phases sequentially…', '正在顺序运行固定与自适应阶段…'],
  ['Benchmark complete. These are throughput/latency results, not accuracy.', '基准完成。这些是吞吐/延迟结果，不是准确率。'],
  ['Benchmark stopped. Partial results are shown.', '基准已停止，显示部分结果。'],
  ['The result is a comparison, not a promise that the task-aware policy wins.', '结果是对比，不保证任务感知策略一定胜出。'],
  ['Gateway timings · first streamed text is the observable first-token proxy', 'Gateway 时序 · 首段流式文本是可观测首 Token 代理'],
  ['Reported gateway tokens', '报告的 Gateway Token'],
  ['Client token exposure', '客户端令牌暴露'],
  ['Refresh failed. Showing the last known ledger.', '刷新失败，显示上次已知账本。'],
  ['Cost is unavailable while the Mock provider is active. No unknown real cost is represented as zero.', 'Mock Provider 活动时费用不可用。未知真实费用不显示为零。'],
  ['Gateway cost is unavailable. Inference is not blocked by this dashboard query.', 'Gateway 费用不可用。推理不会被此仪表盘查询阻塞。'],
  ['Cost is unavailable while the Mock provider is active. Unknown real cost is never shown as zero.', 'Mock Provider 活动时费用不可用。未知真实费用绝不显示为零。'],
  ['Rolling dispatch', '滚动调度'],
  ['Simulated tokens', '模拟 Token'],
  ['Visual transfer', '视觉传输'],
  ['Perception P95', '感知 P95'],
  ['tracking P95', '跟踪 P95'],
  ['event processing P95', '事件处理 P95'],
  ['Admission P95', '准入 P95'],
  ['queue wait P95', '队列等待 P95'],
  ['First text P95', '首段文本 P95'],
  ['Effective response P95', '有效响应 P95'],
  ['recent policy suppressions', '最近策略抑制'],
  ['stale partials suppressed', '已抑制过期片段'],
  ['Reported usage', '报告用量'],
  ['Gateway cost unavailable', 'Gateway 费用不可用'],
  ['Gateway estimate', 'Gateway 估算'],
  ['cost · unavailable', '费用 · 不可用'],
  ['logical slots', '逻辑槽位'],
  ['slots held', '槽位占用'],
  ['in flight', '在途'],
  ['peaks', '峰值'],
  ['settled', '已结算'],
  ['provisional', '暂定'],
  ['quarantined', '已隔离'],
  ['reported', '已报告'],
  ['queued', '排队'],
  ['held', '预留'],
  ['frame', '帧'],
  ['frames', '帧'],
  ['captured', '已捕获'],
  ['buffered', '已缓冲'],
  ['bytes', '字节'],
  ['requests', '请求'],
  ['request', '请求'],
  ['unanswered', '未回答'],
  ['running', '运行中'],
  ['free', '空闲'],
  ['ready', '就绪'],
  ['active', '活动'],
  ['idle', '空闲'],
  ['foreground', '前台'],
  ['background', '后台'],
  ['detector', '检测器'],
  ['Detector', '检测器'],
  ['monitor', '监视器'],
  ['Monitor', '监视器'],
  ['scene', '场景'],
  ['Still', '静止'],
  ['Slow motion', '慢动作'],
  ['Fast motion', '快速运动'],
  ['Text event', '文本事件'],
  ['Video', '视频'],
  ['Waiting', '等待中'],
  ['Synthetic system monitor', '合成系统监视器'],
  ['scripted-text', '脚本文本'],
  ['mock', 'Mock'],
  ['Adaptive', '自适应'],
  ['Global', '全局'],
  ['Fixed', '固定'],
  ['Read status text', '读取状态文本'],
  ['Task', '任务'],
  ['Slot', '槽位'],
  ['Frame', '帧'],
  ['No frame yet', '尚无帧'],
  ['No observations', '无观察'],
  ['No semantic events', '无语义事件'],
  ['unknown usage', '未知用量'],
  ['unknown', '未知'],
  ['failed', '失败'],
  ['cancelled', '已取消'],
  ['completed', '已完成'],
  ['pending', '待处理'],
];


const WORDS_ZH: Readonly<Record<string, string>> = {
  input: '输入', inputs: '输入', output: '输出', outputs: '输出', source: '来源', session: '会话',
  model: '模型', total: '总计', adaptive: '自适应', fixed: '固定', off: '关闭', on: '开启',
  age: '时间', ret: '次检索', FG: '前台', BG: '后台', heuristic: '启发式', WAIT: '等待',
  observation: '观察', observations: '观察', streaming: '流式', queue: '队列', Queue: '队列',
  admitted: '已准入', Admitted: '已准入', ready: '就绪', idle: '空闲', running: '运行中',
  free: '空闲', pending: '待处理', frames: '帧', frame: '帧', bytes: '字节', requests: '请求',
  request: '请求', unanswered: '未回答', failed: '失败', cancelled: '已取消', completed: '已完成',
  rejected: '已拒绝', expired: '已过期', invalidated: '已失效', receipts: '回执',
  detection: '检测', visual: '视觉', tasks: '任务', task: '任务', latency: '延迟', slots: '槽位', slot: '槽位', peak: '峰值', cache: '缓存', transfer: '传输', context: '上下文', scheduler: '调度器', failures: '失败', sent: '已发送', received: '收到', selected: '已选', retained: '保留', latest: '最新', scene: '场景', detector: '检测器',
};

function translateDynamic(source: string): string {
  const patterns: readonly [RegExp, string][] = [
    [/^Frame (\d+)$/, '帧 $1'],
    [/^Frame #(\d+) · (.+)$/, '帧 #$1 · $2'],
    [/^No frame yet$/, '尚无帧'],
    [/^(\d+) \/ (\d+) latest input frames kept$/, '$1 / $2 帧最新输入已保留'],
    [/^Both strategies delivered (.+) frames from the same (.+) input frames\.$/, '两种策略从相同的 $2 个输入帧中发送了 $1 帧。'],
    [/^(.+) delivered (.+) more frames than (.+) from the same (.+) input frames\.$/, '$1 比 $3 从相同的 $4 个输入帧中多发送 $2 帧。'],
    [/^(.+) captured · (.+) input FPS · (.+) buffered · (.+) visual transfers \/ 5 s$/, '$1 已捕获 · $2 输入 FPS · $3 已缓冲 · $4 次视觉传输 / 5 秒'],
    [/^(.+)\/(.+) slots held · (.+) queued$/, '$1/$2 槽位占用 · $3 排队'],
    [/^(\d+) \/ (\d+) slots held · (\d+) queued$/, '$1 / $2 槽位占用 · $3 排队'],
    [/^Frame #(.+) · (.+)$/, '帧 #$1 · $2'],
    [/^t\+(.+) s · (.+)$/, 't+$1 秒 · $2'],
    [/^selected · (.+)$/, '已选 · $1'],
    [/^(.+) fps$/, '$1 FPS'],
    [/^(.+) ms$/, '$1 毫秒'],
  ];
  let out = source;
  for (const [regex, replacement] of patterns) {
    if (regex.test(source)) { out = source.replace(regex, replacement); break; }
  }
  for (const [from, to] of [...TERMS_ZH].sort((a, b) => b[0].length - a[0].length)) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  const wordPattern = new RegExp('\\b(' + Object.keys(WORDS_ZH).sort((a, b) => b.length - a.length).join('|') + ')\\b', 'g');
  out = out.replace(wordPattern, (word) => WORDS_ZH[word] ?? word);
  return out;
}
