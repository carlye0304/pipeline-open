import {
  createNativeReviewDiffHighlighter,
  type HighlightNativeReviewDiffVisibleRowsInput,
  type NativeReviewDiffHighlightChunk,
} from "@t3tools/client-runtime/native-review-diff-highlighter";

import { tokenizeCode } from "../../lib/highlights.ts";

export type { HighlightNativeReviewDiffVisibleRowsInput, NativeReviewDiffHighlightChunk };

export const highlightNativeReviewDiffVisibleRows = createNativeReviewDiffHighlighter({
  tokenizeCode,
});
