/**
 * [INPUT]: 独立预览文档中的代码块。移植乔木剪藏 291a877f 的 code-preservation.ts。
 * [OUTPUT]: protectCodeBlocks 暂存缩进和语言。restoreCodeMarkdown 恢复围栏和表格内代码。
 * [POS]: 仅在预览页运行。保留上游 MIT 许可，见 public/clip-licenses.txt。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface CodeBlock { token: string; text: string; language: string; inTable: boolean }

function languageOf(element: Element): string {
  const value = element.getAttribute('data-language') || element.getAttribute('data-lang')
    || element.className?.match(/(?:^|\s)language-([^\s]+)/)?.[1] || '';
  return /^[\w#+.-]+$/.test(value) ? value : '';
}

function codeText(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll('button, .line-numbers-rows, .linenumber, .lineno, .cm-gutters, [aria-hidden="true"]').forEach(node => node.remove());
  const lines = Array.from(copy.children);
  if (lines.length && lines.every(line => line.matches('.cm-line, .line, [data-line], .ec-line'))) {
    return lines.map(line => line.childNodes.length === 1 && line.firstChild?.nodeName === 'BR' ? '' : textWithBreaks(line)).join('\n');
  }
  return textWithBreaks(copy);
}

function textWithBreaks(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue || '';
  if (node.nodeName === 'BR') return '\n';
  return Array.from(node.childNodes).map(textWithBreaks).join('');
}

export function escapeCode(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inlineCodeHtml(text: string, language: string): string {
  const code = escapeCode(text).replace(/\n/g, '&#10;').replace(/\t/g, '&#9;')
    .replace(/\|/g, '&#124;').replace(/`/g, '&#96;');
  return `<pre><code${language ? ` class="language-${language}"` : ''}>${code}</code></pre>`;
}

export function protectCodeBlocks(doc: Document, source?: Document): CodeBlock[] {
  const records: CodeBlock[] = [];
  let prefix: string;
  do { prefix = `QCCode${Math.random().toString(36).slice(2)}X`; } while (doc.documentElement.textContent?.includes(prefix));

  const liveCodes = source ? Array.from(source.querySelectorAll('code')) : [];
  const styledCodes = new Set<Element>(Array.from(doc.querySelectorAll('code')).filter((_, index) => {
    const live = liveCodes[index];
    if (!live || !source?.defaultView?.getComputedStyle) return false;
    try {
      const style = source.defaultView.getComputedStyle(live);
      return /^(pre|pre-wrap|break-spaces)$/.test(style.whiteSpace) && /^(block|inline-block)$/.test(style.display);
    } catch { return false; } // 测试文档不保证存在样式环境。
  }));
  const candidates = Array.from(doc.querySelectorAll('pre, [data-code-block="true"], code'));
  for (const block of candidates) {
    if (!block.parentNode || !doc.documentElement.contains(block)) continue;
    if (block.tagName === 'CODE' && (!styledCodes.has(block) || block.closest('pre, [data-code-block="true"]'))) continue;
    if (block.querySelector('.cm-gap')) continue;
    const content = block.querySelector('.cm-content') || block.querySelector('[data-code-block-source] code') || block.querySelector('code') || block;
    if (block.hasAttribute('data-code-block') && content === block) continue;

    if (block.tagName === 'PRE' && block.querySelectorAll('code').length > 1) continue;
    const text = codeText(content);
    const language = languageOf(content) || languageOf(block);
    const token = `${prefix}${records.length}Z`;
    records.push({ token, text, language, inTable: !!block.closest('table') });
    const pre = doc.createElement('pre');

    for (const attribute of Array.from(block.attributes)) pre.setAttribute(attribute.name, attribute.value);
    const code = doc.createElement('code');
    if (language) code.setAttribute('data-lang', language);

    code.textContent = `${token}START${text}${token}END`;
    pre.appendChild(code);
    block.replaceWith(pre);
  }
  return records;
}

export function restoreCodeMarkdown(markdown: string, records: CodeBlock[]): string {
  for (const { token, text, language, inTable } of records) {

    markdown = markdown.replace(new RegExp('(<code\\b[^>]*>)' + token + '(?=</code>)', 'g'), (_, opening: string) => opening + escapeCode(text));
    if (inTable) {

      markdown = markdown.replace(new RegExp('```[^`\\n]*?' + token + ' *```', 'g'), () => inlineCodeHtml(text, language));
    }
    const fence = '`'.repeat(Array.from(text.matchAll(/`+/g)).reduce((length, match) => Math.max(length, match[0].length + 1), 3));
    const pattern = new RegExp('(^[^\\n]*?)```[^\\n]*\\n([ \\t>]*?)' + token + '\\n([ \\t>]*?)```(?=\\n|$)', 'gm');
    markdown = markdown.replace(pattern, (_, opening: string, body: string, closing: string) => {

      if (text.includes('\t') && (opening || body || closing)) {
        return opening + inlineCodeHtml(text.endsWith('\n') ? text : text + '\n', language);
      }

      const list = opening.match(/^([ \t>]*)(?:\d+[.)]|[-+*]) +$/);
      if (list) body = closing = list[1] + ' '.repeat(opening.length - list[1].length);
      const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
      return opening + fence + language + '\n' + lines.map(line => body + line).join('\n') + '\n' + closing + fence;
    });
  }
  return markdown;
}
