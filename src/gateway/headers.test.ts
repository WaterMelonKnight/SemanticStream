import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MEDIAPIPE_RUNTIME_VERSION } from '../perception/types';
import { contentSecurityPolicyFor } from './server';

describe('Cloudflare Pages headers', () => {
  it('keeps versioned immutable caching without overriding MIME types', async () => {
    const headers = await readFile('public/_headers', 'utf8');
    expect(headers).toContain(`/mediapipe/wasm/${MEDIAPIPE_RUNTIME_VERSION}/*`);
    expect(headers).toContain('Cache-Control: public, max-age=31536000, immutable');
    expect(headers).not.toContain('Content-Type: application/wasm');
    expect(headers).not.toMatch(/\/mediapipe\/wasm\/\*[\s\S]*Content-Type/);
  });

  it('keeps the local-LLM origins scoped to Agent, not Perception', () => {
    expect(contentSecurityPolicyFor('agent.html')).toContain('https://huggingface.co');
    expect(contentSecurityPolicyFor('agent.html')).toContain('https://raw.githubusercontent.com');
    expect(contentSecurityPolicyFor('perception.html')).not.toContain('https://huggingface.co');
  });

  it('defines two independent complete CSP blocks for clean and .html perception paths', async () => {
    const headers = await readFile('public/_headers', 'utf8');
    const lines = headers.split('\n');
    const findRule = (path: string): string[] | undefined => {
      const index = lines.indexOf(path);
      if (index < 0) return undefined;
      const rule: string[] = [];
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        const line = lines[cursor];
        if (line.trim() === '' || line.startsWith('#')) break;
        if (!line.startsWith('  ')) break;
        rule.push(line.trim());
      }
      return rule;
    };
    const clean = findRule('/perception');
    const html = findRule('/perception.html');
    for (const rule of [clean, html]) {
      expect(rule).toBeDefined();
      expect(rule).toHaveLength(1);
      expect(rule![0]).toMatch(/^Content-Security-Policy: /);
      expect(rule![0]).toContain("script-src 'self' 'wasm-unsafe-eval'");
      expect(rule![0]).toContain("worker-src 'self' blob:");
      expect(rule![0]).toContain('https://storage.googleapis.com');
    }
    expect(headers).not.toContain('Content-Type: application/wasm');
    expect(findRule('/runtime.html')).toBeUndefined();
    const agent = findRule('/agent');
    const agentHtml = findRule('/agent.html');
    for (const rule of [agent, agentHtml]) {
      expect(rule).toHaveLength(1);
      expect(rule![0]).toContain('https://huggingface.co');
      expect(rule![0]).toContain('https://raw.githubusercontent.com');
      expect(rule![0]).toContain('https://*.xethub.hf.co');
      expect(rule![0]).toContain('https://us.aws.cdn.hf.co');
      expect(rule![0]).toContain('https://us.gcp.cdn.hf.co');
      expect(rule![0]).toContain('https://cdn-lfs-us-1.hf.co');
      expect(rule![0]).toContain('https://cdn-lfs-eu-1.hf.co');
      expect(rule![0]).toContain('https://cas-server.xethub.hf.co');
      expect(rule![0]).toContain('https://cas-server.xethub-eu.hf.co');
      expect(rule![0]).toContain('https://transfer.xethub.hf.co');
      expect(rule![0]).toContain('https://transfer.xethub-eu.hf.co');
      expect(rule![0]).not.toContain("connect-src *");
    }
    expect(findRule('/perception')![0]).not.toContain('https://huggingface.co');
  });
});
