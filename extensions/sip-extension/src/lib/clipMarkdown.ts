/**
 * [INPUT]: Sip 已圈定的正文 HTML。沿用乔木剪藏 291a877f 的 defuddle.ts 转换路径。
 * [OUTPUT]: createMarkdownContent 返回可编辑的 Markdown。
 * [POS]: 仅独立预览页加载 Defuddle。先保护代码再统一转换。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createMarkdownContent as upstreamMarkdown } from 'defuddle/full';
import { protectCodeBlocks, restoreCodeMarkdown } from './clipCode.ts';

export function createMarkdownContent(content: string, url: string, parser: Pick<DOMParser, 'parseFromString'> = new DOMParser()): string {
  const doc = parser.parseFromString(`<!doctype html><html><head></head><body>${content}</body></html>`, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,form,input,textarea,button,select,template,noscript,base').forEach(node => node.remove());
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      if (/^on|^(style|srcdoc|srcset)$/i.test(attr.name)) el.removeAttribute(attr.name);
      if (/^(href|src)$/i.test(attr.name) && !/^(https?:|#)/i.test(attr.value)) el.removeAttribute(attr.name);
    }
  }
  const blocks = protectCodeBlocks(doc);
  if (!blocks.length) return upstreamMarkdown(doc.body.innerHTML, url);
  const codes = Array.from(doc.querySelectorAll('pre > code'));
  for (const block of blocks) {
    const code = codes.find(node => node.textContent?.startsWith(block.token + 'START'));
    if (code) code.textContent = block.token;
  }
  const markdown = restoreCodeMarkdown(upstreamMarkdown(doc.body.innerHTML, url), blocks);
  if (blocks.some(block => markdown.includes(block.token))) throw new Error('无法完整保留代码块，请使用一键剪藏');
  return markdown;
}
