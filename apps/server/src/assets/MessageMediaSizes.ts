import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2MessageMediaSizes } from "@t3tools/contracts/orchestrationV2";
import type { ImageDimensions } from "@t3tools/shared/imageDimensions";
import {
  classifyMarkdownImageSource,
  markdownImageSizeKey,
  viewedImageMarkdownSource,
} from "@t3tools/shared/markdownLinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import {
  createViewedImageAttachmentId,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import { SAFE_IMAGE_FILE_EXTENSIONS } from "../imageMime.ts";
import { toHostDrivePath } from "../workspace/hostDrivePath.ts";
import {
  HEADER_IMAGE_EXTENSIONS,
  openMediaFile,
  readImageDimensionsFromHeader,
  readImageDimensionsFromOpenFile,
  readOpenMediaFileBytes,
} from "./MediaFile.ts";

// Later images in a reply that embeds more size themselves as their asset URLs arrive.
const MESSAGE_MEDIA_SIZES_MAX = 32;

const VIEWED_IMAGE_EXTENSION_ALIASES: Readonly<Record<string, string>> = {
  ".apng": ".png",
  ".jfif": ".jpg",
  ".tif": ".tiff",
};

interface ViewedImageSnapshot {
  readonly dimensions: ImageDimensions | null;
  readonly attachmentId: string | null;
}

/** The pixel size of a host image, or null when it is missing or its header gives none. */
const readHostImageSize = Effect.fn("MessageMediaSizes.readHostImageSize")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  // The reader refuses non-canonical paths (`./`, symlinks); asset URLs resolve them first too.
  return yield* toHostDrivePath(filePath).pipe(
    Effect.flatMap((hostPath) => fileSystem.realPath(hostPath)),
    Effect.flatMap(readImageDimensionsFromHeader),
    Effect.orElseSucceed(() => null),
  );
});

/**
 * Reads dimensions and persists a thread-scoped attachment copy of a tool-viewed image so
 * temporary screenshots and later-deleted workspace files stay viewable in thread history.
 */
export const snapshotViewedImage = Effect.fn("MessageMediaSizes.snapshotViewedImage")(function* (
  viewedPath: string,
  workspaceRoot: string,
  options?: {
    readonly threadId: string;
    readonly attachmentsDir: string;
  },
) {
  // The clients' own rule. It refuses network paths, which Windows would sign in to.
  const source = classifyMarkdownImageSource(viewedImageMarkdownSource(viewedPath), workspaceRoot);
  if (source._tag !== "WorkspaceFile") {
    return { dimensions: null, attachmentId: null } satisfies ViewedImageSnapshot;
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const canonicalFile = yield* toHostDrivePath(source.path).pipe(
    Effect.flatMap((hostPath) => fileSystem.realPath(hostPath)),
    Effect.orElseSucceed(() => null),
  );
  if (canonicalFile === null) {
    return { dimensions: null, attachmentId: null } satisfies ViewedImageSnapshot;
  }

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* openMediaFile(canonicalFile).pipe(Effect.orElseSucceed(() => null));
      if (file === null) return { dimensions: null, attachmentId: null };

      const dimensions = yield* readImageDimensionsFromOpenFile(canonicalFile, file);
      if (options === undefined) return { dimensions, attachmentId: null };

      const attachmentId = yield* Effect.gen(function* () {
        const canonicalAttachmentsDir = yield* fileSystem
          .realPath(options.attachmentsDir)
          .pipe(Effect.orElseSucceed(() => null));
        if (
          canonicalAttachmentsDir !== null &&
          path.dirname(canonicalFile) === canonicalAttachmentsDir
        ) {
          const stem = path.basename(canonicalFile, path.extname(canonicalFile));
          const threadSegment = toSafeThreadAttachmentSegment(options.threadId);
          if (
            threadSegment !== null &&
            parseThreadSegmentFromAttachmentId(stem) === threadSegment &&
            resolveAttachmentPathById({
              attachmentsDir: options.attachmentsDir,
              attachmentId: stem,
            }) !== null
          ) {
            return stem;
          }
        }

        const rawExtension = path.extname(canonicalFile).toLowerCase();
        const storedExtension = VIEWED_IMAGE_EXTENSION_ALIASES[rawExtension] ?? rawExtension;
        if (!SAFE_IMAGE_FILE_EXTENSIONS.has(storedExtension)) return null;

        const bytes = yield* readOpenMediaFileBytes(
          canonicalFile,
          file,
          PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
        );
        if (bytes === null) return null;

        const id = createViewedImageAttachmentId(options.threadId, bytes);
        if (id === null) return null;

        const targetPath = resolveAttachmentRelativePath({
          attachmentsDir: options.attachmentsDir,
          relativePath: `${id}${storedExtension}`,
        });
        if (targetPath === null) return null;

        if (!(yield* fileSystem.exists(targetPath))) {
          yield* fileSystem.makeDirectory(options.attachmentsDir, { recursive: true });
          const tempDirectory = yield* fileSystem.makeTempDirectoryScoped({
            directory: options.attachmentsDir,
            prefix: ".viewed-img-",
          });
          const tempPath = path.join(tempDirectory, `snapshot${storedExtension}`);
          yield* fileSystem.writeFile(tempPath, bytes);
          yield* fileSystem
            .rename(tempPath, targetPath)
            .pipe(
              Effect.catch((error) =>
                fileSystem
                  .exists(targetPath)
                  .pipe(Effect.flatMap((exists) => (exists ? Effect.void : Effect.fail(error)))),
              ),
            );
        }

        return id;
      }).pipe(Effect.orElseSucceed(() => null));

      return { dimensions, attachmentId };
    }),
  );
});

/** The pixel size of the image a tool opened, from the path the tool reported. */
export const readViewedImageSize = Effect.fn("MessageMediaSizes.readViewedImageSize")(function* (
  viewedPath: string,
  workspaceRoot: string,
) {
  return (yield* snapshotViewedImage(viewedPath, workspaceRoot)).dimensions;
});

/**
 * Reads the pixel sizes of the local images a finished message embeds, resolving relative paths
 * the way clients do. Missing or unreadable files are left out.
 */
export const readMessageMediaSizes = Effect.fn("MessageMediaSizes.read")(function* (
  markdown: string,
  workspaceRoot: string,
) {
  const path = yield* Path.Path;
  // Most replies embed no image; only those pay for the chat pipeline's parse.
  if (!/!\[|<img\b/i.test(markdown)) return undefined;
  const { chatMarkdownImageSources } = yield* Effect.promise(
    () => import("@t3tools/shared/markdownPipeline"),
  );
  // The renderer's own parse, so escapes, character references and theme variants key as clients see them.
  const files = [...new Set(chatMarkdownImageSources(markdown))]
    .flatMap((destination) => {
      const source = classifyMarkdownImageSource(destination, workspaceRoot);
      return source._tag === "WorkspaceFile" &&
        HEADER_IMAGE_EXTENSIONS.has(path.extname(source.path).toLowerCase())
        ? [{ key: markdownImageSizeKey(destination), path: source.path }]
        : [];
    })
    .slice(0, MESSAGE_MEDIA_SIZES_MAX);
  if (files.length === 0) return undefined;
  const read = yield* Effect.forEach(
    files,
    (file) =>
      readHostImageSize(file.path).pipe(
        Effect.map((size) => (size === null ? [] : [[file.key, size] as const])),
      ),
    { concurrency: 4 },
  );
  const entries = read.flat();
  const sizes: OrchestrationV2MessageMediaSizes | undefined =
    entries.length === 0 ? undefined : Object.fromEntries(entries);
  return sizes;
});
