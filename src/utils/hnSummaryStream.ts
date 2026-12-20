/**
 * [INPUT]: pure TypeScript helper with zero runtime dependencies
 * [OUTPUT]: exports PartialHnSummaryPreview and parsePartialHnSummaryStream for progressive JSON rendering including live unclosed bodyMd prose
 * [POS]: Parses in-progress streamed HN V3 summary JSON so users see mood/verdict/factCheck/bodyMd appear word by word before generation completes
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface PartialHnSummaryPreview {
  mood?: string;
  verdict?: string;
  factCheck?: string;
  bodyMd?: string;
  highlights: string[];
  topicHeadings: string[];
}

function unescapeJsonString(raw: string): string {
  return raw.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g, (_, esc: string) => {
    switch (esc) {
      case '"':
        return '"';
      case "\\":
        return "\\";
      case "/":
        return "/";
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      default:
        if (esc.startsWith("u") && esc.length === 5) {
          const code = parseInt(esc.slice(1), 16);
          return Number.isFinite(code) ? String.fromCharCode(code) : "";
        }
        return esc;
    }
  });
}

function extractStringField(src: string, key: string): string | undefined {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`);
  const match = re.exec(src);
  if (!match) return undefined;
  const val = unescapeJsonString(match[1]).trim();
  if (!val || val.toLowerCase() === "null") return undefined;
  return val;
}

/**
 * Extracts a JSON string value even while it is still streaming (unclosed quote),
 * safely dropping any incomplete trailing escape sequence (`\` or `\uXX`).
 */
function extractStreamingStringField(src: string, key: string): string | undefined {
  const keyRe = new RegExp(`"${key}"\\s*:\\s*"`);
  const keyMatch = keyRe.exec(src);
  if (!keyMatch) return undefined;
  let i = keyMatch.index + keyMatch[0].length;
  let raw = "";
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      if (i + 1 >= src.length) break; // incomplete trailing backslash
      const next = src[i + 1];
      if (next === "u") {
        if (i + 5 >= src.length) break; // incomplete trailing \uXXXX
        raw += src.slice(i, i + 6);
        i += 6;
        continue;
      }
      raw += c + next;
      i += 2;
      continue;
    }
    if (c === '"') break;
    raw += c;
    i++;
  }
  const val = unescapeJsonString(raw).trim();
  if (!val || val.toLowerCase() === "null") return undefined;
  return val;
}

function extractCompletedStringArray(src: string, key: string): string[] {
  const keyRe = new RegExp(`"${key}"\\s*:\\s*\\[`);
  const keyMatch = keyRe.exec(src);
  if (!keyMatch) return [];
  const start = keyMatch.index + keyMatch[0].length;
  const out: string[] = [];
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "]") break;
    if (ch === '"') {
      i++;
      let buf = "";
      let closed = false;
      while (i < src.length) {
        const c = src[i];
        if (c === "\\" && i + 1 < src.length) {
          buf += c + src[i + 1];
          i += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          i++;
          break;
        }
        buf += c;
        i++;
      }
      if (!closed) break;
      const val = unescapeJsonString(buf).trim();
      if (val) out.push(val);
      continue;
    }
    if (ch === "{") break;
    i++;
  }
  return out;
}

function extractTopicHeadings(src: string): string[] {
  const idx = src.indexOf('"topics"');
  if (idx < 0) return [];
  const tail = src.slice(idx);
  const re = /"heading"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(tail)) !== null) {
    const val = unescapeJsonString(m[1]).trim();
    if (val) out.push(val);
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * Extracts completed top-level fields and live unclosed `bodyMd` prose from a partially
 * streamed JSON object produced by `/hn/discussion/generate`.
 */
export function parsePartialHnSummaryStream(raw: string): PartialHnSummaryPreview {
  const src = raw || "";
  return {
    mood: extractStringField(src, "mood"),
    verdict: extractStringField(src, "verdict"),
    factCheck: extractStringField(src, "factCheck"),
    bodyMd: extractStreamingStringField(src, "bodyMd"),
    highlights: extractCompletedStringArray(src, "highlights"),
    topicHeadings: extractTopicHeadings(src),
  };
}
