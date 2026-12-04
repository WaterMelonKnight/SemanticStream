import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en, formatNumber, onLocaleChange, preferredLocale, setLocale, t, translateText } from './index';
import { zhCN, type MessageKey } from './catalog';
import { actionLabel, categoryLabel, eventLabel, stateLabel } from './display';

const storage = new Map<string, string>();
const fakeStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
};

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', fakeStorage);
  setLocale('en', false);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('translation catalog', () => {
  it('has a non-empty Chinese entry for every English key', () => {
    const keys = Object.keys(zhCN) as MessageKey[];
    expect(keys.length).toBeGreaterThan(200);
    for (const key of keys) {
      expect(en[key], key).toBe(key);
      expect(zhCN[key].trim().length, key).toBeGreaterThan(0);
    }
  });

  it('interpolates typed messages in both locales without translating IDs', () => {
    expect(t('REQUEST LOAD · REVISION {n}', { n: 3 })).toBe('REQUEST LOAD · REVISION 3');
    setLocale('zh-CN', false);
    expect(t('REQUEST LOAD · REVISION {n}', { n: 3 })).toBe('请求负载 · 修订 3');
    expect(translateText('Frame 0012')).toBe('帧 0012');
    expect(translateText('https://example.test/runtime?model=frames')).toBe('https://example.test/runtime?model=frames');
    expect(translateText('Playing active · model ready.mp4. Frames stay on this device.')).toBe('正在播放 active · model ready.mp4。帧保留在此设备上。');
    expect(translateText('OBJECT_TEMPORARILY_LOST')).toBe('OBJECT_TEMPORARILY_LOST');
  });

  it('formats numbers with the active locale', () => {
    setLocale('en', false);
    expect(formatNumber(1234.5)).toBe('1,234.5');
    setLocale('zh-CN', false);
    expect(formatNumber(1234.5)).toBe('1,234.5');
  });
});

describe('language preference', () => {
  it('uses Chinese browser languages unless a saved preference exists', () => {
    vi.stubGlobal('navigator', { language: 'zh-CN', languages: ['zh-CN', 'en'] });
    expect(preferredLocale()).toBe('zh-CN');
    storage.set('semanticstream.locale', 'en');
    expect(preferredLocale()).toBe('en');
    vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] });
    expect(preferredLocale()).toBe('en');
  });

  it('persists only the locale and notifies listeners without reload', () => {
    const seen: string[] = [];
    const off = onLocaleChange((next) => seen.push(next));
    setLocale('zh-CN');
    expect(storage.get('semanticstream.locale')).toBe('zh-CN');
    expect(seen).toEqual(['zh-CN']);
    setLocale('en');
    expect(storage.get('semanticstream.locale')).toBe('en');
    expect(seen).toEqual(['zh-CN', 'en']);
    off();
    setLocale('zh-CN');
    expect(seen).toEqual(['zh-CN', 'en']);
  });

  it('localizes display-only category/event/state labels without exposing raw IDs', () => {
    setLocale('zh-CN', false);
    expect(categoryLabel('person')).toBe('人');
    expect(eventLabel('OBJECT_TEMPORARILY_LOST')).toBe('对象暂时丢失');
    expect(stateLabel('TENTATIVE')).toBe('暂定');
    expect(stateLabel('CONFIRMED')).toBe('已确认');
    expect(stateLabel('TEMPORARILY_LOST')).toBe('暂时丢失');
    expect(eventLabel('OBJECT_REAPPEARED')).toBe('对象重新出现');
    expect(eventLabel('OBJECT_STATIONARY')).toBe('对象静止');
    expect(actionLabel('WAIT')).toBe('等待');
    setLocale('en', false);
    expect(categoryLabel('person')).toBe('person');
    expect(eventLabel('OBJECT_TEMPORARILY_LOST')).toBe('OBJECT_TEMPORARILY_LOST');
  });

  it('keeps every page on the same i18n initializer and catalog title', async () => {
    const entries = ['src/main.ts', 'src/perception.ts', 'src/runtime-lab.ts', 'src/agent-lab.ts'];
    const pages = ['index.html', 'perception.html', 'runtime.html', 'agent.html'];
    for (const entry of entries) expect(await readFile(entry, 'utf8')).toContain("import './i18n/i18n.css'");
    for (const page of pages) expect(await readFile(page, 'utf8')).toContain('<html lang="en">');
    expect(zhCN['SemanticStream — Visual stream demo']).toBe('SemanticStream — 视觉流演示');
    expect(zhCN['SemanticStream · Integrated Agent Lab']).toBe('SemanticStream · 集成 Agent 实验室');
  });
});
