import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import { readViewedImageSize, snapshotViewedImage } from "./MessageMediaSizes.ts";

const PNG_3X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==",
  "base64",
);

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

it.layer(NodeServices.layer)("readViewedImageSize", (it) => {
  it.effect("reads the image a tool opened, but never touches a network path", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "viewed-image-" });
      yield* fileSystem.writeFile(path.join(root, "shot 100%25#1.png"), PNG_3X2);
      const opened: string[] = [];
      const read = (viewedPath: string) =>
        readViewedImageSize(viewedPath, root).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fileSystem,
            realPath: (file) => {
              opened.push(file);
              return fileSystem.realPath(file);
            },
          }),
        );

      assert.deepEqual(yield* read("shot 100%25#1.png"), { width: 3, height: 2 });
      assert.lengthOf(opened, 1);

      // Windows signs in to a share's host as soon as anything opens the path.
      for (const share of [
        "\\\\host\\share\\x.png",
        "//host/share/x.png",
        "file://host/share/x.png",
      ]) {
        assert.isNull(yield* read(share));
      }
      assert.lengthOf(opened, 1);
    }),
  );

  it.effect("snapshots viewed images into thread attachments so deleted files stay readable", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "viewed-image-snap-" });
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "viewed-image-att-",
      });
      const shotPath = path.join(root, "__tmp_verify-popover.png");
      yield* fileSystem.writeFile(shotPath, PNG_3X2);

      const first = yield* snapshotViewedImage(shotPath, root, {
        threadId: "thread-1",
        attachmentsDir,
      });
      assert.deepEqual(first.dimensions, { width: 3, height: 2 });
      assert.isNotNull(first.attachmentId);

      // Deleting the temporary file leaves the thread-scoped snapshot intact.
      yield* fileSystem.remove(shotPath);
      const storedPath = resolveAttachmentPathById({
        attachmentsDir,
        attachmentId: first.attachmentId!,
      });
      assert.isNotNull(storedPath);
      assert.deepEqual(Buffer.from(yield* fileSystem.readFile(storedPath!)), PNG_3X2);

      // Reading an already-stored attachment for the same thread reuses it without duplicating.
      const reused = yield* snapshotViewedImage(storedPath!, root, {
        threadId: "thread-1",
        attachmentsDir,
      });
      assert.equal(reused.attachmentId, first.attachmentId);

      // Overwriting the same path with different bytes gets a distinct snapshot id.
      yield* fileSystem.writeFile(shotPath, PNG_1X1);
      const second = yield* snapshotViewedImage(shotPath, root, {
        threadId: "thread-1",
        attachmentsDir,
      });
      assert.deepEqual(second.dimensions, { width: 1, height: 1 });
      assert.isNotNull(second.attachmentId);
      assert.notEqual(second.attachmentId, first.attachmentId);
    }),
  );
});
