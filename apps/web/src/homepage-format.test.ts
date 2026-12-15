import { describe, expect, it } from 'vitest';
import { homepageFormat } from '../homepage-format.js';
import proxy from '../proxy.js';

describe('homepage content negotiation', () => {
  it.each([
    [undefined, 'html'],
    ['*/*', 'html'],
    ['text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'html'],
    ['text/markdown', 'markdown'],
    ['text/markdown, */*', 'markdown'],
    ['text/html;q=0.5, TEXT/MARKDOWN;q=0.9', 'markdown'],
    ['text/markdown;q=0.5, text/html;q=0.9', 'html'],
    ['text/markdown;q=0, text/html', 'html'],
    ['text/html;q=0, text/*;q=0.8', 'markdown'],
    ['text/*;q=0.8', 'html'],
    ['application/json', 'unacceptable'],
  ])('handles Accept %s', (accept, expected) => {
    expect(homepageFormat(accept)).toBe(expected);
  });

  it('serves the same quickstart directly and by negotiation', async () => {
    const url = 'https://hermit.example/';
    const markdown = proxy(
      new Request(url, { headers: { Accept: 'text/markdown' } }),
    );
    const html = proxy(new Request(url, { headers: { Accept: 'text/html' } }));
    const direct = proxy(new Request(new URL('/llms.txt', url)));
    const skill = proxy(new Request(new URL('/SKILL.md', url)));
    const head = proxy(
      new Request(url, {
        method: 'HEAD',
        headers: { Accept: 'text/markdown' },
      }),
    );
    const body = await markdown.text();
    expect(body).toContain('GET /discovery/resources');
    expect(await direct.text()).toBe(body);
    expect(await skill.text()).toBe(body);
    expect(skill.headers.get('Content-Type')).toBe(
      'text/markdown; charset=utf-8',
    );
    expect(await head.text()).toBe('');
    expect(markdown.headers.get('Content-Type')).toBe(
      'text/markdown; charset=utf-8',
    );
    expect(markdown.headers.get('Vary')).toBe('Accept');
    expect(html.headers.get('x-middleware-next')).toBe('1');
    expect(html.headers.get('Vary')).toBe('Accept');
  });
});
