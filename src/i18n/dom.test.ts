import { parseHTML } from 'linkedom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
let document: Document;
let setLocale: (locale: 'en' | 'zh-CN') => void;

beforeAll(async () => {
  const parsed = parseHTML('<!doctype html><html lang="en"><head><title>SemanticStream · Integrated Agent Lab</title></head>'
    + '<body><header><span>Sampling</span><span aria-label="Language">x</span></header>'
    + '<main><h1>Lightweight visual perception</h1><p>Model not loaded</p>'
    + '<ul id="answers"><li class="output">Sampling Runtime Model</li></ul>'
    + '<input id="question" value="user Sampling text" /></main></body></html>');
  document = parsed.document as unknown as Document;
  vi.stubGlobal('document', document);
  vi.stubGlobal('Node', parsed.Node);
  vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); } });
  vi.stubGlobal('navigator', { language: 'zh-CN', languages: ['zh-CN'] });
  const i18n = await import('./index');
  setLocale = i18n.setLocale;
  i18n.initI18n();
});

describe('DOM locale switching', () => {
  it('translates static text and metadata without reloading or touching user/model output', () => {
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe('SemanticStream · 集成 Agent 实验室');
    expect(document.querySelector('h1')?.textContent).toBe('轻量视觉感知');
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
    expect(document.querySelector('#answers')?.textContent).toBe('Sampling Runtime Model');
    expect((document.querySelector('#question') as HTMLInputElement).value).toBe('user Sampling text');
  });

  it('retains a marker after a locale switch, proving no page reload is required', () => {
    const marker = { alive: true };
    (globalThis as { __i18nMarker?: unknown }).__i18nMarker = marker;
    setLocale('zh-CN');
    expect((globalThis as { __i18nMarker?: unknown }).__i18nMarker).toBe(marker);
    expect(document.documentElement.lang).toBe('zh-CN');
  });
});
