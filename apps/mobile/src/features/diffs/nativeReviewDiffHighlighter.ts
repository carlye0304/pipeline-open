import {
  createNativeReviewDiffHighlighter,
  type HighlightNativeReviewDiffVisibleRowsInput,
  type NativeReviewDiffHighlightChunk,
} from "@t3tools/client-runtime/native-review-diff-highlighter";

import { tokenizeCode } from "../../lib/highlights";
import { diffHighlightTraceId, traceDiffHighlight } from "./nativeReviewDiffTrace";

export type { HighlightNativeReviewDiffVisibleRowsInput, NativeReviewDiffHighlightChunk };

export const highlightNativeReviewDiffVisibleRows = createNativeReviewDiffHighlighter({
  tokenizeCode,
  tracer: {
    traceId: diffHighlightTraceId,
    trace: traceDiffHighlight,
  },
});
