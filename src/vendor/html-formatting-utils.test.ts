import { describe, expect, it } from 'vitest';
import { formatContentAsHtml, renderEmbedAsHtml } from 'discrub-core/html-formatting-utils';
import type { HtmlFormattingContext } from 'discrub-core/types/html-formatting-types';

const context: HtmlFormattingContext = { userMap: {}, channelMap: {}, guildRoles: [] };
const url = 'https://example.com/test';

const links = (html: string): string[] => {
  expect(html).not.toContain('href="<a');
  expect(html).not.toContain('\x00DCPH');
  const element = document.createElement('div');
  element.innerHTML = html;
  return Array.from(element.querySelectorAll('a'), (a) => a.getAttribute('href')!);
};

describe('HTML hyperlink rendering', () => {
  it.each([1, 2, 3, 10, 100])('renders %i copies of the same URL once per occurrence', (count) => {
    const content = Array(count).fill(url).join('\n');
    const html = formatContentAsHtml(content, context);
    expect(links(html)).toEqual(Array(count).fill(url));
    expect(html.length).toBeLessThan(count * 200);
    const element = document.createElement('div');
    element.innerHTML = html;
    expect(element.textContent).toBe(content);
  });

  it.each([
    [url, `${url}/longer`],
    [`${url}/longer`, url],
    [`${url}?a=1`, `${url}?a=12`],
  ])('preserves URLs with a shared prefix: %s, %s', (first, second) => {
    expect(links(formatContentAsHtml(`${first}\n${second}`, context))).toEqual([first, second]);
  });

  it('preserves whitespace around repeated links', () => {
    const content = `before\t${url}\n\n  ${url} after`;
    const html = formatContentAsHtml(content, context);
    expect(links(html)).toEqual([url, url]);
    const element = document.createElement('div');
    element.innerHTML = html;
    expect(element.textContent).toBe(content);
  });

  it('keeps URL query strings out of markdown formatting', () => {
    const query = 'https://example.com/a__b__c?q=one&x=_two_';
    expect(links(formatContentAsHtml(`${query}\n${query}`, context))).toEqual([query, query]);
  });

  it('does not replace a URL inside an existing markdown anchor', () => {
    const html = formatContentAsHtml(`[Example](${url})\n${url}\n${url}`, context);
    expect(links(html)).toEqual([url, url, url]);
    expect(html).toContain('>Example</a>');
  });

  it('preserves markdown formatting inside a link label', () => {
    const html = formatContentAsHtml(`[**Example**](${url})\n${url}`, context);
    expect(links(html)).toEqual([url, url]);
    expect(html).toContain('<strong>Example</strong></a>');
  });

  it('does not linkify a URL inside an existing anchor label', () => {
    const html = formatContentAsHtml(`[See ${url} here](https://example.org)\n${url}`, context);
    expect(links(html)).toEqual(['https://example.org', url]);
  });

  it('preserves explicit autolinks beside repeated plain links', () => {
    expect(links(formatContentAsHtml(`<${url}>\n${url}\n${url}`, context))).toEqual([url, url, url]);
  });

  it('leaves inline code URLs unlinked', () => {
    const html = formatContentAsHtml(`\`${url}\`\n${url}\n${url}`, context);
    expect(links(html)).toEqual([url, url]);
    expect(html).toContain(`<code class="inline-code">${url}</code>`);
  });

  it('leaves fenced code URLs unlinked', () => {
    const html = formatContentAsHtml(`\`\`\`text\n${url}\n\`\`\`\n${url}\n${url}`, context);
    expect(links(html)).toEqual([url, url]);
    expect(html).toContain('<pre class="code-block">');
  });

  it('keeps heading markup outside a link URL', () => {
    const html = formatContentAsHtml(`# See ${url}\n${url}`, context);
    expect(links(html)).toEqual([url, url]);
    expect(html).toContain('</a></h1>');
  });

  it.each([`# ${url}`, `-# ${url}`])('links a URL immediately after a block marker: %s', content => {
    expect(links(formatContentAsHtml(content, context))).toEqual([url]);
  });

  it('continues escaping user supplied HTML', () => {
    const html = formatContentAsHtml(`<script>alert(1)</script>\n${url}\n${url}`, context);
    expect(links(html)).toEqual([url, url]);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('uses the corrected formatter for embed descriptions and fields', () => {
    const html = renderEmbedAsHtml({
      description: `${url}\n${url}`,
      fields: [{ name: 'Links', value: `${url}\n${url}`, inline: false }],
    }, { formattingContext: context });
    expect(links(html)).toEqual([url, url, url, url]);
  });
});
