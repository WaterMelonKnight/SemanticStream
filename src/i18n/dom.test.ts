import { parseHTML } from 'linkedom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
let document: Document;
let setCanvasLabel: typeof import('./index').setCanvasLabel;
let opaqueText: typeof import('./index').opaqueText;
let setLocale: (locale: 'en' | 'zh-CN') => void;

beforeAll(async () => {
  const parsed = parseHTML('<!doctype html><html lang="en"><head><title>SemanticStream · Integrated Agent Lab</title></head>'
    + '<body><header><span>Sampling</span><span aria-label="Language">x</span></header>'
    + '<main><h1>Lightweight visual perception</h1><p>Model not loaded</p>'
    + '<ul id="answers"><li class="output">Sampling Runtime Model</li></ul>'
    + '<input id="question" value="user Sampling text" placeholder="Ask about the current scene…" aria-label="Question" /></main></body></html>');
  document = parsed.document as unknown as Document;
  vi.stubGlobal('document', document);
  vi.stubGlobal('Node', parsed.Node);
  vi.stubGlobal('MutationObserver', parsed.MutationObserver);
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); } });
  vi.stubGlobal('navigator', { language: 'zh-CN', languages: ['zh-CN'] });
  const i18n = await import('./index');
  setLocale = i18n.setLocale;
  setCanvasLabel = i18n.setCanvasLabel;
  opaqueText = i18n.opaqueText;
  i18n.initI18n();
});

describe('DOM locale switching', () => {
  it('translates static text and metadata without reloading or touching user/model output', () => {
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe('SemanticStream · 集成 Agent 实验室');
    expect(document.querySelector('h1')?.textContent).toBe('轻量视觉感知');
    expect(document.querySelector('#question')?.getAttribute('aria-label')).toBe('问题');
    expect(document.querySelector('#question')?.getAttribute('placeholder')).not.toBe('Ask about the current scene…');
    expect(document.querySelector('#answers')?.textContent).toBe('Sampling Runtime Model');
    expect((document.querySelector('#question') as HTMLInputElement).value).toBe('user Sampling text');
    expect(document.querySelector('.i18n-switch')?.querySelectorAll('button')).toHaveLength(2);
    // A browser-derived default is not persisted; only explicit choices are.
    expect(storage.size).toBe(0);

    setLocale('en');
    expect(storage.get('semanticstream.locale')).toBe('en');
    expect([...storage.keys()]).toEqual(['semanticstream.locale']);
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('SemanticStream · Integrated Agent Lab');
    expect(document.querySelector('h1')?.textContent).toBe('Lightweight visual perception');
    expect(document.querySelector('#question')?.getAttribute('aria-label')).toBe('Question');
    expect(document.querySelector('#question')?.getAttribute('placeholder')).toBe('Ask about the current scene…');
    expect(document.querySelector('#answers')?.textContent).toBe('Sampling Runtime Model');
    expect((document.querySelector('#question') as HTMLInputElement).value).toBe('user Sampling text');
  });

  it('translates attributes on inserted descendants, reapplies updates and restores the latest English source', async () => {
    setLocale('zh-CN');
    const row = document.createElement('div');
    const button = document.createElement('button');
    button.setAttribute('title', 'Language');
    button.setAttribute('aria-label', 'Pause video');
    row.append(button);
    document.body.append(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(button.getAttribute('title')).toBe('语言');
    expect(button.getAttribute('aria-label')).toBe('暂停视频');
    button.setAttribute('aria-label', 'Play video');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(button.getAttribute('aria-label')).toBe('播放视频');
    setLocale('en');
    expect(button.getAttribute('aria-label')).toBe('Play video');
    expect(button.getAttribute('title')).toBe('Language');
  });

  it('keeps user and model fields opaque while localizing nearby labels and a paused canvas', async () => {
    setLocale('zh-CN');
    const row = document.createElement('div');
    const raw = 'Sampling · active <b>Language</b>';
    row.append(opaqueText(raw), ' · Language');
    const canvas = document.createElement('canvas');
    row.append(canvas);
    document.body.append(row);
    setCanvasLabel(canvas, 'Bounded decision timeline showing the latest {count} of {capacity} input frames. Adaptive sent {adaptive} and fixed sent {fixed} in this window.',
      { count: 5, capacity: 120, adaptive: 2, fixed: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(row.textContent).toBe(raw + ' · 语言');
    expect(row.querySelector('b')).toBeNull();
    expect(canvas.getAttribute('aria-label')).not.toContain('latest');
    setLocale('en');
    expect(canvas.getAttribute('aria-label')).toContain('latest 5 of 120');
    expect(row.textContent).toBe(raw + ' · Language');
  });

  it('retains a marker after a locale switch, proving no page reload is required', () => {
    const marker = { alive: true };
    (globalThis as { __i18nMarker?: unknown }).__i18nMarker = marker;
    setLocale('zh-CN');
    expect((globalThis as { __i18nMarker?: unknown }).__i18nMarker).toBe(marker);
    expect(document.documentElement.lang).toBe('zh-CN');
  });
});
