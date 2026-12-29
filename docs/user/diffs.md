# Code workbench and workspace files

Inspect Git changes, browse repository files, peek at base revisions, follow symbol usages, and send line-specific references to your agent without leaving the thread.

## Code workbench

Open the **Code** tab in the right panel (web and desktop, shortcut `C` from the panel menu) to inspect the thread's checkout:

- **File tree (`Cmd/Ctrl+B`)**: Switch between **Changed** files and **All files**. In [multi-repo projects](./multi-repo-projects.md), use the repository switcher at the top of the tree to switch repositories.
- **Quick search (`Cmd/Ctrl+P`)**: Jump to files and symbols across the active repository.
- **View modes**: Switch between **In-Editor Review** (inline change markers with base-version peek), **Unified Diff**, and **Pure Source**.
- **Navigation & tabs**: Open multiple files in workbench tabs, navigate back/forward through visited locations, inspect symbol definitions and usages, and pick a dedicated editor color theme from the workbench theme menu.
- **Line references (`+`)**: Click **+** beside a line in the Code workbench to attach a `file:line` reference chip directly into the composer.

## Workspace file previews

Open files from agent file links, chat attachments, or the Code workbench.

On web and desktop, a file link in the chat opens in a dialog so the right panel keeps what it was showing. **Open in panel** moves the file beside the conversation: code files and folders open in the **Code** workbench, while rich preview-only formats (images, PDFs, audio, video, Office/OpenDocument, EPUB, and ZIP archives) open in a dedicated preview tab. To open files in the panel every time, change **Settings → Chat → Open file links in**.

- Supports syntax-highlighted code/JSON, rendered and raw views for Markdown, HTML, CSV, and TSV, PDF previews, and ZIP browsing. Large files open automatically when the app and environment run on the same machine. If a remote file exceeds the preview download limit, select **Load anyway**.
- Files outside the workspace open read-only.
- When editing a workspace file in a preview dialog/tab (editing over a remote connection requires `filesystem:write`), edits save automatically. If an agent changes the same file while you edit it, Pipeline keeps both texts and asks which one to use.

## Inline PR review comments

In a [Pull request](./source-control.md#create-review-and-merge-pull-requests) **Code** tab, select lines to leave inline review comments, or press `mod+f` to search across loaded diff files.

## Diff settings

Configure defaults for Pull Request **Code** tab diffs in **Settings → Diffs & pull requests**:

- **Diff layout**: Unified (stacked) or split (side-by-side).
- **Diff colors**: Standard or colorblind-friendly palettes.
- **Hide whitespace changes**: Ignore whitespace-only edits.
- **Default diff file state**: Expanded or collapsed by default.
- **Open pull requests and changes panels proactively**: Automatically open relevant panels when turns finish.
- **Open pull requests in Pipeline**: Open PR and local commit links inside Pipeline instead of an external browser (`Cmd/Ctrl+Click` always opens in your external browser).
