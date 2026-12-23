/**
 * [INPUT]: articleInk 按阅读底色校验原文字色；wechatLinks 将 wechat2rss `/link-proxy/` 跳转解包为直链原文。depends on TextView / TextViewBlock / TextViewDocument / TextViewImage / TextViewInline from "nsh/base", openImageLightbox from "../store/appStore", and resolveSocialMediaUrl from "./socialMeta"
 * [OUTPUT]: exports ArticleImageItem, PreparedDocumentImages, normalizeArticleImageUrl, isSkippableGalleryImage, looksLikeImageUrl, sanitizeImageCaption, prepareDocumentImages, openDocumentImageLightbox, and openMarkdownImageLightbox
 * [POS]: Pure AST utility normalizing inline document images across RSS, Obsidian, BilingualArticleBody, HnReaderPane, external fulltext, and AI companion Markdown — promoting mixed-paragraph content images to standalone responsive blocks, stripping fixed pixel dimensions that cause overflow/clipping, and bridging every image to the unified MediaLightbox with gallery paging
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  TextView,
  type TextViewBlock,
  type TextViewDocument,
  type TextViewImage,
  type TextViewInline,
} from "nsh/base";
import { articleInk, type ReadingColors } from "./articleInk";
import { openImageLightbox } from "../store/appStore";
import { resolveSocialMediaUrl } from "./socialMeta";
import {
  WECHAT_OPEN_IN_BROWSER_LABEL,
  isWechatMobileOpenText,
  unwrapWechatLinkProxyUrl,
} from "./wechatLinks";

export interface ArticleImageItem {
  src: string;
  caption?: string | null;
}

export interface PreparedDocumentImages {
  doc: TextViewDocument;
  images: ArticleImageItem[];
}

const SKIP_GALLERY_SRC_RE =
  /(?:spacer|pixel|tracking|1x1|favicon|twemoji|emoji\/|shields\.io|badgen\.net|\.svg(?:$|\?))/i;

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp)(?:$|\?|#)/i;

const KNOWN_IMAGE_HOST_RE =
  /(?:substackcdn\.com\/image|substack-post-media|pbs\.twimg\.com\/media|sinaimg\.cn|mmbiz\.qpic\.cn|zhimg\.com|miro\.medium\.com|i\.imgur\.com|wp-content\/uploads|raw\.githubusercontent\.com|user-images\.githubusercontent\.com|private-user-images\.githubusercontent\.com)/i;

const GENERIC_CAPTION_RE =
  /^(?:image|img|photo|picture|pic|配图|X\s*配图|图片|cover|banner|avatar|\d+)$/i;

const BARE_FILENAME_RE = /^[\w.-]+\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/** Normalizes relative, protocol-relative, and anti-hotlink social/WeChat image URLs. */
export function normalizeArticleImageUrl(raw: string, baseUrl?: string | null): string {
  const trimmed = (raw ?? "").trim().replace(/&amp;/gi, "&");
  if (!trimmed) return "";

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:") || lower.startsWith("file:") || lower.startsWith("blob:")) {
    return trimmed;
  }

  let resolved = trimmed;
  if (resolved.startsWith("//")) {
    resolved = `https:${resolved}`;
  } else if (!/^https?:\/\//i.test(resolved)) {
    const base = (baseUrl ?? "").trim();
    if (/^https?:\/\//i.test(base)) {
      try {
        resolved = new URL(resolved, base).href;
      } catch {
        // Keep original string if URL resolution fails
      }
    }
  }

  if (/^https?:\/\//i.test(resolved)) {
    return resolveSocialMediaUrl(resolved, "image");
  }
  return resolved;
}

/** Skips tracking pixels, tiny decorative icons/badges, and SVGs from the Lightbox gallery. */
export function isSkippableGalleryImage(img: TextViewImage): boolean {
  const src = (img.src ?? "").trim();
  if (!src) return true;
  if (/^data:image\/svg/i.test(src)) return true;
  if (SKIP_GALLERY_SRC_RE.test(src)) return true;
  if (typeof img.width === "number" && img.width > 0 && img.width <= 32) return true;
  if (typeof img.height === "number" && img.height > 0 && img.height <= 32) return true;
  return false;
}

/** Checks whether a link destination points directly to an image asset or CDN. */
export function looksLikeImageUrl(url: string): boolean {
  const clean = (url ?? "").trim();
  if (!clean) return false;
  return IMAGE_EXT_RE.test(clean) || KNOWN_IMAGE_HOST_RE.test(clean);
}

/** Filters generic placeholder alt/title strings into clean optional Lightbox captions. */
export function sanitizeImageCaption(img: TextViewImage): string | null {
  const raw = (img.title || img.alt || "").trim();
  if (!raw || raw.length <= 1) return null;
  if (GENERIC_CAPTION_RE.test(raw)) return null;
  if (/^https?:\/\//i.test(raw)) return null;
  if (BARE_FILENAME_RE.test(raw)) return null;
  if (raw.length > 160) return `${raw.slice(0, 159)}…`;
  return raw;
}

function isWhitespaceText(node: TextViewInline): boolean {
  if (node.type === "break") return true;
  if (node.type !== "text") return false;
  return node.text.replace(/[\s\u00a0\u200b\u200c\u200d\ufeff]+/g, "") === "";
}

function extractSoleImageFromInlines(
  content: TextViewInline[],
  allowLink = false
): (TextViewImage & { type: "image" }) | null {
  let found: (TextViewImage & { type: "image" }) | null = null;
  for (const child of content) {
    if (isWhitespaceText(child)) continue;
    if (child.type === "image" && !found) {
      found = child;
      continue;
    }
    if (
      !found &&
      (child.type === "textStyle" ||
        child.type === "strong" ||
        child.type === "emphasis" ||
        child.type === "underline" ||
        child.type === "small" ||
        child.type === "highlight" ||
        (allowLink && child.type === "link"))
    ) {
      const inner = extractSoleImageFromInlines(child.content, allowLink);
      if (inner) {
        found = inner;
        continue;
      }
    }
    return null;
  }
  return found;
}

function extractSoleImageFromLink(content: TextViewInline[]): (TextViewImage & { type: "image" }) | null {
  return extractSoleImageFromInlines(content, false);
}

function hasSingleNonWhitespaceInline(inlines: TextViewInline[], targetIdx: number): boolean {
  for (let i = 0; i < inlines.length; i++) {
    if (i === targetIdx) continue;
    if (!isWhitespaceText(inlines[i])) return false;
  }
  return true;
}

function stripBlockImageDimensions(
  img: TextViewImage & { type: "image" }
): TextViewImage & { type: "image" } {
  if (img.width === undefined && img.height === undefined) return img;
  // Preserve compact explicit dimensions (e.g. small diagrams/QR codes <= 360pt)
  // that fit comfortably inside any reading column without overflow or layout shift.
  const smallWidth = typeof img.width === "number" && img.width > 0 && img.width <= 360;
  const smallOrUnsetHeight =
    img.height === undefined ||
    (typeof img.height === "number" && img.height > 0 && img.height <= 360);
  if (smallWidth && smallOrUnsetHeight) return img;
  const { width: _w, height: _h, ...rest } = img;
  return rest;
}

function isFormattingWrapper(
  node: TextViewInline
): node is Extract<
  TextViewInline,
  {
    type:
      | "textStyle"
      | "strong"
      | "emphasis"
      | "strikethrough"
      | "underline"
      | "superscript"
      | "subscript"
      | "small"
      | "highlight";
  }
> {
  return (
    node.type === "textStyle" ||
    node.type === "strong" ||
    node.type === "emphasis" ||
    node.type === "strikethrough" ||
    node.type === "underline" ||
    node.type === "superscript" ||
    node.type === "subscript" ||
    node.type === "small" ||
    node.type === "highlight"
  );
}

/** Returns the image if this inline node represents a standalone non-skippable content image. */
function extractBlockContentImage(
  node: TextViewInline
): (TextViewImage & { type: "image" }) | null {
  if (node.type === "image") {
    return isSkippableGalleryImage(node) ? null : node;
  }
  if (node.type === "link" || isFormattingWrapper(node)) {
    const sole = extractSoleImageFromInlines(node.content, true);
    if (sole && !isSkippableGalleryImage(sole)) return sole;
  }
  return null;
}

function hasAnyBlockContentImage(inlines: TextViewInline[]): boolean {
  for (const node of inlines) {
    if (extractBlockContentImage(node)) return true;
    if (isFormattingWrapper(node) && hasAnyBlockContentImage(node.content)) {
      return true;
    }
  }
  return false;
}

function trimEdgeBreaks(inlines: TextViewInline[]): TextViewInline[] {
  let start = 0;
  let end = inlines.length;
  while (start < end && isWhitespaceText(inlines[start])) start++;
  while (end > start && isWhitespaceText(inlines[end - 1])) end--;
  if (start === 0 && end === inlines.length) return inlines;
  return inlines.slice(start, end);
}

type SplitInlineSegment =
  | { kind: "inlines"; content: TextViewInline[] }
  | { kind: "image"; image: TextViewImage & { type: "image" } };

/**
 * Splits a mixed paragraph's inline stream around non-skippable content images so each
 * content image becomes its own standalone paragraph (clamped to content box width with
 * natural aspect ratio) instead of an inline-in-text image that overflows or shrinks.
 */
function splitInlinesByBlockImages(inlines: TextViewInline[]): SplitInlineSegment[] {
  const segments: SplitInlineSegment[] = [];
  let current: TextViewInline[] = [];

  function flushCurrent() {
    const trimmed = trimEdgeBreaks(current);
    if (trimmed.length > 0) {
      segments.push({ kind: "inlines", content: trimmed });
    }
    current = [];
  }

  for (const node of inlines) {
    const blockImg = extractBlockContentImage(node);
    if (blockImg) {
      flushCurrent();
      segments.push({ kind: "image", image: stripBlockImageDimensions(blockImg) });
      continue;
    }
    if (isFormattingWrapper(node) && hasAnyBlockContentImage(node.content)) {
      const childSegs = splitInlinesByBlockImages(node.content);
      for (const seg of childSegs) {
        if (seg.kind === "image") {
          flushCurrent();
          segments.push(seg);
        } else {
          current.push({ ...node, content: seg.content });
        }
      }
      continue;
    }
    current.push(node);
  }

  flushCurrent();
  return segments;
}

function extractInlinePlainText(inlines: TextViewInline[]): string {
  let out = "";
  for (const node of inlines) {
    if (node.type === "text") {
      out += node.text;
    } else if (node.type === "code") {
      out += node.code;
    } else if (
      node.type === "link" ||
      node.type === "strong" ||
      node.type === "emphasis" ||
      node.type === "strikethrough" ||
      node.type === "underline" ||
      node.type === "superscript" ||
      node.type === "subscript" ||
      node.type === "small" ||
      node.type === "highlight" ||
      node.type === "textStyle"
    ) {
      out += extractInlinePlainText(node.content);
    }
  }
  return out;
}

/**
 * Rewrites image URLs across a TextViewDocument AST, unwraps standalone/image-linked `<img>`
 * wrappers so clicks open the unified Lightbox instead of jumping out to the browser,
 * promotes mixed-paragraph content images to standalone responsive blocks without fixed
 * pixel overflow, and collects clean gallery items in reading order.
 */
export function prepareDocumentImages(
  doc: TextViewDocument,
  opts?: { baseUrl?: string | null; colors?: ReadingColors }
): PreparedDocumentImages {
  let resolveInk: ReturnType<typeof articleInk> | undefined;
  const baseUrl = opts?.baseUrl ?? null;
  const images: ArticleImageItem[] = [];
  const seenSrc = new Set<string>();

  function collectImage(img: TextViewImage): TextViewImage {
    const normalizedSrc = normalizeArticleImageUrl(img.src, baseUrl);
    const nextImg: TextViewImage =
      normalizedSrc && normalizedSrc !== img.src ? { ...img, src: normalizedSrc } : img;

    if (!isSkippableGalleryImage(nextImg) && nextImg.src && !seenSrc.has(nextImg.src)) {
      seenSrc.add(nextImg.src);
      images.push({
        src: nextImg.src,
        caption: sanitizeImageCaption(nextImg),
      });
    }
    return nextImg;
  }

  function mapInlines(inlines: TextViewInline[], allowUnwrapStandalone: boolean, inheritInk = false): TextViewInline[] {
    let changed = false;
    const out: TextViewInline[] = [];

    for (let i = 0; i < inlines.length; i++) {
      const node = inlines[i];
      if (node.type === "image") {
        const nextImg = collectImage(node);
        if (nextImg !== node) {
          changed = true;
          out.push({ type: "image", ...nextImg });
        } else {
          out.push(node);
        }
        continue;
      }

      if (node.type === "link") {
        const soleImg = extractSoleImageFromLink(node.content);
        if (soleImg) {
          const normalizedHref = normalizeArticleImageUrl(node.url, baseUrl);
          const candidateSrc = normalizeArticleImageUrl(soleImg.src, baseUrl);
          const candidateCheck: TextViewImage = { ...soleImg, src: candidateSrc };
          const isStandalone =
            allowUnwrapStandalone && hasSingleNonWhitespaceInline(inlines, i);
          if (
            !isSkippableGalleryImage(candidateCheck) &&
            (looksLikeImageUrl(normalizedHref) || looksLikeImageUrl(node.url) || isStandalone)
          ) {
            const collected = collectImage(soleImg);
            changed = true;
            out.push({ type: "image", ...collected });
            continue;
          }
        }

        const nextContent = mapInlines(node.content, false, true);
        const unwrappedUrl = unwrapWechatLinkProxyUrl(node.url, baseUrl);
        if (unwrappedUrl) {
          const rewrittenContent = isWechatMobileOpenText(extractInlinePlainText(nextContent))
            ? [{ type: "text" as const, text: WECHAT_OPEN_IN_BROWSER_LABEL }]
            : nextContent;
          changed = true;
          out.push({ ...node, url: unwrappedUrl, content: rewrittenContent });
          continue;
        }
        if (nextContent !== node.content) {
          changed = true;
          out.push({ ...node, content: nextContent });
        } else {
          out.push(node);
        }
        continue;
      }

      if (
        node.type === "strong" ||
        node.type === "emphasis" ||
        node.type === "strikethrough" ||
        node.type === "underline" ||
        node.type === "superscript" ||
        node.type === "subscript" ||
        node.type === "small" ||
        node.type === "highlight" ||
        node.type === "textStyle"
      ) {
        // 链接和实色标记由 NSH 自行配色。只校验发布者的字色，保留粗体与文本位置。
        const nextContent = mapInlines(node.content, false, inheritInk || node.type === "highlight");
        if (node.type === "textStyle" && node.color && opts?.colors) {
          const color = inheritInk ? undefined : (resolveInk ??= articleInk(opts.colors))(node.color);
          if (color !== node.color) {
            changed = true;
            out.push({ ...node, content: nextContent, color });
            continue;
          }
        }
        if (nextContent !== node.content) {
          changed = true;
          out.push({ ...node, content: nextContent });
        } else {
          out.push(node);
        }
        continue;
      }

      out.push(node);
    }

    return changed ? out : inlines;
  }

  function mapBlocks(blocks: TextViewBlock[]): TextViewBlock[] {
    let changed = false;
    const nextBlocks: TextViewBlock[] = [];

    for (const block of blocks) {
      switch (block.type) {
        case "paragraph": {
          const nextContent = mapInlines(block.content, true);
          if (hasAnyBlockContentImage(nextContent)) {
            const segments = splitInlinesByBlockImages(nextContent);
            if (segments.length > 0) {
              const isUnchangedSingleImage =
                segments.length === 1 &&
                segments[0].kind === "image" &&
                block.content.length === 1 &&
                block.content[0] === segments[0].image;
              if (!isUnchangedSingleImage) {
                changed = true;
                for (const seg of segments) {
                  if (seg.kind === "image") {
                    nextBlocks.push({ type: "paragraph", content: [seg.image] });
                  } else {
                    nextBlocks.push({ type: "paragraph", content: seg.content });
                  }
                }
                break;
              }
            }
          }
          if (nextContent !== block.content) {
            changed = true;
            nextBlocks.push({ ...block, content: nextContent });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "heading": {
          const nextContent = mapInlines(block.content, false);
          if (nextContent !== block.content) {
            changed = true;
            nextBlocks.push({ ...block, content: nextContent });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "blockquote": {
          const nextChildren = mapBlocks(block.children);
          if (nextChildren !== block.children) {
            changed = true;
            nextBlocks.push({ ...block, children: nextChildren });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "list": {
          let listChanged = false;
          const nextItems = block.items.map((item) => {
            const nextChildren = mapBlocks(item.children);
            if (nextChildren !== item.children) {
              listChanged = true;
              return { ...item, children: nextChildren };
            }
            return item;
          });
          if (listChanged) {
            changed = true;
            nextBlocks.push({ ...block, items: nextItems });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "details": {
          const nextSummary = mapInlines(block.summary, false);
          const nextChildren = mapBlocks(block.children);
          if (nextSummary !== block.summary || nextChildren !== block.children) {
            changed = true;
            nextBlocks.push({ ...block, summary: nextSummary, children: nextChildren });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "table": {
          let tableChanged = false;
          const normalizeCellInlines = (cellContent: TextViewInline[]): TextViewInline[] => {
            const mapped = mapInlines(cellContent, true);
            const soleImg = extractSoleImageFromInlines(mapped, true);
            if (soleImg && !isSkippableGalleryImage(soleImg)) {
              const clean = stripBlockImageDimensions(soleImg);
              if (mapped.length !== 1 || mapped[0] !== clean) {
                return [clean];
              }
            }
            return mapped;
          };
          const nextHead = block.head.map((cell) => {
            const nextContent = normalizeCellInlines(cell.content);
            if (nextContent !== cell.content) {
              tableChanged = true;
              return { ...cell, content: nextContent };
            }
            return cell;
          });
          const nextRows = block.rows?.map((row) =>
            row.map((cell) => {
              const nextContent = normalizeCellInlines(cell.content);
              if (nextContent !== cell.content) {
                tableChanged = true;
                return { ...cell, content: nextContent };
              }
              return cell;
            })
          );
          if (tableChanged) {
            changed = true;
            nextBlocks.push({ ...block, head: nextHead, rows: nextRows });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "custom": {
          const nextChildren = block.children ? mapBlocks(block.children) : undefined;
          const nextContent = block.content ? mapInlines(block.content, false) : undefined;
          if (nextChildren !== block.children || nextContent !== block.content) {
            changed = true;
            nextBlocks.push({ ...block, children: nextChildren, content: nextContent });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        default:
          nextBlocks.push(block);
          break;
      }
    }

    return changed ? nextBlocks : blocks;
  }

  const nextBlocks = mapBlocks(doc.blocks);
  let footnotesChanged = false;
  const nextFootnotes = doc.footnotes?.map((fn) => {
    const nextChildren = mapBlocks(fn.children);
    if (nextChildren !== fn.children) {
      footnotesChanged = true;
      return { ...fn, children: nextChildren };
    }
    return fn;
  });

  const nextDoc: TextViewDocument =
    nextBlocks !== doc.blocks || footnotesChanged
      ? { ...doc, blocks: nextBlocks, footnotes: nextFootnotes }
      : doc;

  return { doc: nextDoc, images };
}

/** Opens the unified MediaLightbox at the clicked image within the prepared document gallery. */
export function openDocumentImageLightbox(
  images: ArticleImageItem[],
  clickedSrc: string,
  originUrl?: string | null
): void {
  const rawClicked = (clickedSrc ?? "").trim();
  const normalized = normalizeArticleImageUrl(rawClicked, originUrl);
  const idx = images.findIndex(
    (item) => item.src === rawClicked || (normalized !== "" && item.src === normalized)
  );
  if (idx >= 0) {
    openImageLightbox(
      images.map((item) => item.src),
      idx,
      {
        originUrl: originUrl ?? null,
        captions: images.map((item) => item.caption ?? null),
      }
    );
    return;
  }

  const fallback = normalized || rawClicked;
  if (!fallback) return;
  openImageLightbox([fallback], 0, { originUrl: originUrl ?? null });
}

/** Lazy on-click helper for Markdown surfaces (e.g. AI Companion Deep Read / Guide / Chat). */
export function openMarkdownImageLightbox(
  markdown: string,
  clickedSrc: string,
  originUrl?: string | null
): void {
  const parsed = TextView.parse(markdown || "");
  const prepared = prepareDocumentImages(parsed, { baseUrl: originUrl });
  openDocumentImageLightbox(prepared.images, clickedSrc, originUrl);
}
