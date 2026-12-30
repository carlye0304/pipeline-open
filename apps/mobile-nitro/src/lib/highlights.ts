import {
  createCodeTokenizer,
  type HighlightedToken,
  type HighlightScheme,
  type TokenizedCode,
} from "@t3tools/client-runtime/highlight-language";
import { T3Highlights } from "app-t3highlights";

export type { HighlightedToken, HighlightScheme, TokenizedCode };

// @pierre/highlights compiled to native code (Modules/T3Highlights) on iOS and Android.
let nativeHighlights: T3Highlights | null | undefined;
function highlighter(): T3Highlights | null {
  if (nativeHighlights === undefined) {
    try {
      nativeHighlights = new T3Highlights();
    } catch {
      nativeHighlights = null;
    }
  }
  return nativeHighlights;
}

/** Keep native records compact; expand only lines a client will display. */
export const tokenizeCode = createCodeTokenizer((code, id) => highlighter()?.tokenize(code, id));
