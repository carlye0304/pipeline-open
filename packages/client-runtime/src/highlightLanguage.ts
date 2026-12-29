import { getFiletypeFromFileName } from "@pierre/diffs/utils/getFiletypeFromFileName";
import { HIGHLIGHTS_LANGUAGE_IDS, HIGHLIGHTS_THEME_STYLES } from "@t3tools/shared/mobileHighlights";

import "./highlightingExtensions.ts";

export type HighlightScheme = "light" | "dark";

export interface HighlightedToken {
  readonly content: string;
  readonly color: string | null;
  readonly fontStyle: number | null;
}

export type HighlightedLines = ReadonlyArray<ReadonlyArray<HighlightedToken>>;

export interface TokenizedCode {
  /** Retained UTF-16 source, compact native records, and line indexes. */
  readonly byteLength: number;
  readonly lineCount: number;
  readonly highlightLine: (
    index: number,
    scheme: HighlightScheme,
  ) => ReadonlyArray<HighlightedToken> | undefined;
}

const LINE_END = 0xffffffff;
// Longer lines stay one plain token so a minified line does not become
// thousands of native text runs.
const MAX_HIGHLIGHTED_LINE_LENGTH = 1_000;

/** The native lexer ID for a @pierre/highlights language name, or 0 (plain text). */
export function highlightLanguageId(language: string): number {
  return Object.hasOwn(HIGHLIGHTS_LANGUAGE_IDS, language) ? HIGHLIGHTS_LANGUAGE_IDS[language]! : 0;
}

/** A @pierre/highlights language for a fence language or file path, or `text`. */
export function resolveHighlightLanguage(input: {
  readonly language?: string | null;
  readonly path?: string;
}): string {
  const hinted = input.language?.trim().toLowerCase();
  if (hinted && highlightLanguageId(hinted) !== 0) return hinted;
  const detected = input.path ? getFiletypeFromFileName(input.path)?.toLowerCase() : undefined;
  if (detected && highlightLanguageId(detected) !== 0) return detected;
  return "text";
}

/** Keep native records compact; expand only lines a client will display. */
export function createCodeTokenizer(
  tokenizeNative: (code: string, languageId: number) => ArrayBuffer | null | undefined,
): (code: string, language: string) => TokenizedCode {
  return function tokenizeCode(code: string, language: string): TokenizedCode {
    const id = highlightLanguageId(language);
    const buffer = id === 0 ? null : (tokenizeNative(code, id) ?? null);
    const records = buffer ? new Uint32Array(buffer) : null;
    const offsets = [0];
    if (records) {
      for (let record = 0; record < records.length; record += 2) {
        if (records[record + 1] === LINE_END) offsets.push(record + 2);
      }
    } else {
      for (let at = code.indexOf("\n"); at !== -1; at = code.indexOf("\n", at + 1))
        offsets.push(at + 1);
    }
    const lineStarts = Uint32Array.from(offsets);
    return {
      byteLength: code.length * 2 + (records?.byteLength ?? 0) + lineStarts.byteLength,
      lineCount: lineStarts.length,
      highlightLine(index, scheme) {
        if (index < 0 || index >= lineStarts.length) return undefined;
        const first = lineStarts[index]!;
        const next = lineStarts[index + 1];
        if (!records) {
          const end = next === undefined ? code.length : next - (code[next - 2] === "\r" ? 2 : 1);
          const content = code.slice(first, end);
          return content ? [{ content, color: null, fontStyle: null }] : [];
        }
        let start = first === 0 ? 0 : records[first - 2]!;
        const last = next === undefined ? records.length : next - 2;
        const end = last === first ? start : records[last - 2]!;
        if (end - start > MAX_HIGHLIGHTED_LINE_LENGTH) {
          return [{ content: code.slice(start, end), color: null, fontStyle: null }];
        }
        const styles = HIGHLIGHTS_THEME_STYLES[scheme];
        const line: HighlightedToken[] = [];
        for (let at = first; at < last; at += 2) {
          const tokenEnd = records[at]!;
          if (tokenEnd <= start) continue;
          const [color, fontStyle] = styles[records[at + 1]!] ?? styles[0]!;
          line.push({ content: code.slice(start, tokenEnd), color, fontStyle });
          start = tokenEnd;
        }
        return line;
      },
    };
  };
}
