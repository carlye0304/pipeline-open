import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isRichPreviewOnlyFilePath } from "@t3tools/client-runtime/file-preview";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import {
  closeWorkbenchTab,
  resolveDiffDestination,
  type DiffDestination,
  type DiffMode,
  type WorkbenchSidebarTab,
  type WorkbenchTabState,
} from "@t3tools/client-runtime/state/pipelineReadingPath";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WorkbenchDocument, WorkspaceSnapshot } from "@t3tools/contracts/pipelineReadingPath";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { pullRequestDiffPathMatches } from "@t3tools/shared/pullRequestAnchor";
import { useGT } from "gt-react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Eye,
  FolderTree,
  Minimize2Icon,
  Palette,
} from "lucide-react";
import { type CSSProperties, Suspense, use, useEffect, useEffectEvent, useState } from "react";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isContextMenuOpen } from "~/contextMenuFallback";
import {
  selectThreadGitRepositoryPath,
  selectThreadPinnedReadingChains,
  selectThreadReadingChainReveal,
  selectWorkspaceRecentFiles,
  selectWorkspaceRecentLocations,
  useDiffPanelStore,
} from "~/diffPanelStore";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { isEditableFocused } from "~/lib/editableFocus";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { FILE_PREVIEW_DIALOG_ID } from "~/lib/previewFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { isMacPlatform } from "~/lib/utils";
import { isInsideKeybindingCapture, registerCommands } from "~/shortcuts/dispatcher";
import { useEnvironmentQuery } from "~/state/query";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { useHideTestFiles } from "./diffs/useHideTestFiles";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { codeThemes, selectCodeTheme, useCodeTheme } from "./workbench/codeThemes";
import { client, iconClass, Tool, type WorkspaceProps } from "./workbench/common";
import { Editor } from "./workbench/Editor";
import type { EditorFindState } from "./workbench/EditorFindBar";
import { EditorTabs, type WorkbenchTab } from "./workbench/EditorTabs";
import { FileTree } from "./workbench/FileTree";
import { FindInFiles } from "./workbench/FindInFiles";
import { MarkdownPreview } from "./workbench/MarkdownPreview";
import type { ReadingChainOpenTarget } from "./workbench/ReadingChainSidebar";
import { RecentFilesPopup, type RecentPopupMode } from "./workbench/RecentFilesPopup";
import { SearchEverywhere, type SearchEverywhereTab } from "./workbench/SearchEverywhere";
import { WorkbenchDivider } from "./workbench/WorkbenchDivider";

interface Props {
  threadRef: ScopedThreadRef | null;
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  visible: boolean;
  workspaceMutationId: string | null;
  workspaceRoot?: string | undefined;
  maximized: boolean;
  onRestore: () => void;
  destination: DiffDestination | undefined;
  reveal: number | undefined;
  onInsert: ((text: string) => boolean) | undefined;
  onOpenFile?: ((path: string) => void) | undefined;
}
export default function DiffPanel(props: Props) {
  const { threadRef, environmentId, projectId, visible } = props;
  const gt = useGT();
  const checkout =
    useDiffPanelStore((state) => selectThreadGitRepositoryPath(state, threadRef)) ?? undefined;
  if (!projectId) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {props.maximized && (
          <div className="flex h-[40px] shrink-0 items-center justify-end border-b border-border px-2">
            <Restore onClick={props.onRestore} />
          </div>
        )}
        <div className="m-auto p-4 text-center text-xs text-muted-foreground">
          {gt`Choose a project to inspect code.`}
        </div>
      </div>
    );
  }
  return (
    <Repository
      key={JSON.stringify([environmentId, projectId, checkout])}
      {...props}
      projectId={projectId}
      environmentId={environmentId}
      visible={visible}
      checkout={checkout}
    />
  );
}
function ThemeMenu() {
  const gt = useGT();
  const { id } = useCodeTheme();
  return (
    <Menu>
      <MenuTrigger
        aria-label={gt`Code theme`}
        render={<button type="button" data-code-theme-trigger className={iconClass} />}
      >
        <Palette className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end" width="content">
        {[{ id: "system", label: gt`Follow UI`, bg: "var(--background)" }, ...codeThemes].map(
          (choice) => (
            <MenuItem key={choice.id} onClick={() => selectCodeTheme(choice.id)}>
              <span
                className="size-3 rounded-full border border-foreground/25"
                style={{ backgroundColor: choice.bg }}
              />
              {choice.label}
              <span className="ml-auto size-4">
                {choice.id === id && <Check className="size-4" />}
              </span>
            </MenuItem>
          ),
        )}
      </MenuPopup>
    </Menu>
  );
}

function Restore({ onClick }: { onClick: () => void }) {
  const gt = useGT();
  return <Tool icon={Minimize2Icon} label={gt`Restore panel`} onClick={onClick} />;
}
function Repository(props: Props & { projectId: ProjectId; checkout: string | undefined }) {
  const gt = useGT();
  const { projectId, environmentId, threadRef, workspaceMutationId } = props;
  const propNavKey = JSON.stringify([props.destination, props.reveal]);
  const [lastPropNavKey, setLastPropNavKey] = useState(propNavKey);
  const [destination, setDestination] = useState(props.destination);
  if (propNavKey !== lastPropNavKey) {
    setLastPropNavKey(propNavKey);
    setDestination(props.destination);
  }
  const service = destination ? destination.service : props.checkout;
  const workspaceAtom = client.workspace({
    environmentId,
    input: {
      projectId,
      ...(threadRef?.environmentId === environmentId ? { threadId: threadRef.threadId } : {}),
      ...(service ? { service } : {}),
      ...(destination?.pullNumber ? { pullNumber: destination.pullNumber } : {}),
    },
  });
  const query = useEnvironmentQuery(revisionedQuery(workspaceAtom, workspaceMutationId));
  const targetKey = JSON.stringify([service ?? "", destination?.pullNumber ?? null]);
  const [retained, setRetained] = useState<{
    readonly targetKey: string;
    readonly data: WorkspaceSnapshot;
  } | null>(null);
  if (query.data && (retained?.data !== query.data || retained.targetKey !== targetKey)) {
    setRetained({ targetKey, data: query.data });
  }
  const data =
    query.data ?? (retained?.targetKey === targetKey && !query.error ? retained.data : null);
  if (!data)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {props.maximized && (
          <div className="flex h-[40px] items-center justify-end border-b border-border px-2">
            <Restore onClick={props.onRestore} />
          </div>
        )}
        <div className="m-auto flex flex-col items-center gap-3 p-4 text-center text-xs text-muted-foreground">
          {query.error
            ? destination?.pullNumber
              ? gt`This pull request is not available on the checked-out branch.`
              : gt`Could not open this repository.`
            : gt`Loading repository…`}
          {query.error && (
            <button
              type="button"
              onClick={() => {
                if (service) setDestination({});
                else query.refresh();
              }}
            >{gt`Retry`}</button>
          )}
        </div>
      </div>
    );
  const resolved = resolveDiffDestination(data, destination);
  if (resolved !== destination) {
    setDestination(resolved);
    return null;
  }
  return (
    <Workbench
      key={data.active}
      {...props}
      data={data}
      destination={destination}
      navKey={JSON.stringify([destination, props.reveal])}
      onSwitch={(service) => setDestination({ service })}
      onNavigateDestination={(next) => setDestination(next)}
    />
  );
}

const treeOptions = {
  storageKey: "pipeline:diff-tree-width",
  defaultWidth: 236,
  minWidth: 168,
  maxWidth: 520,
  edge: "right",
} as const;

const WORKBENCH_NAV_BLOCKING_LAYERS = [
  "dialog-popup",
  "media-dialog-popup",
  "alert-dialog-popup",
  "command-dialog-popup",
  "menu-popup",
  "select-popup",
  "popover-popup",
  "combobox-popup",
  "autocomplete-popup",
]
  .map((slot) => `[data-slot="${slot}"]:is([data-open],[data-ending-style])`)
  .concat('[data-context-menu="true"]', '[role="alertdialog"]:not([data-closed])', "dialog[open]")
  .join(",");

const DOUBLE_SHIFT_MAX_MS = 400;
const MAX_SELECTION_SEED_CHARS = 200;

function selectedWorkbenchText(view: Window): string {
  const selection = view.getSelection();
  if (!selection || selection.isCollapsed) return "";
  const node = selection.anchorNode;
  const el = node instanceof Element ? node : node?.parentElement;
  if (!el || !el.closest("[data-diff-workbench]")) return "";
  const text = selection.toString().trim();
  if (!text || text.length > MAX_SELECTION_SEED_CHARS || /[\r\n]/.test(text)) return "";
  return text;
}

function isFocusedInChatOrSidebar(doc: Document): boolean {
  const active = doc.activeElement;
  if (!(active instanceof Element)) return false;
  return (
    active.closest(
      '[data-workspace-area="composer"], [data-workspace-area="conversation"], [data-slot="sidebar"]',
    ) !== null
  );
}

function snippetAroundLine(
  head: string,
  line: number,
): {
  readonly snippetStart: number;
  readonly snippet: readonly string[];
} {
  const lines = head.split(/\r?\n/);
  const clamped = Math.max(1, Math.min(line, lines.length));
  const start = Math.max(1, clamped - 1);
  const end = Math.min(lines.length, clamped + 1);
  return {
    snippetStart: start,
    snippet: lines.slice(start - 1, end).map((text) => text.slice(0, 240)),
  };
}

function isMarkdownFile(path: string) {
  return filePreviewKind({ name: path }) === "markdown";
}

function makePosition(
  changed: ReadonlyMap<string, WorkspaceSnapshot["changes"][number]>,
  path: string,
  line?: number,
  column = 1,
  display?: DiffMode,
): WorkbenchTab {
  const item = changed.get(path);
  const defaultMode: DiffMode =
    item?.status === "D"
      ? "unified"
      : item
        ? "review"
        : isMarkdownFile(path) && (line === undefined || line <= 1)
          ? "preview"
          : "source";
  return {
    path,
    line,
    column,
    mode: display ?? defaultMode,
  };
}

function resolveDestinationPosition(
  data: WorkspaceSnapshot,
  changed: ReadonlyMap<string, WorkspaceSnapshot["changes"][number]>,
  destination: DiffDestination | undefined,
): WorkbenchTab {
  const first =
    data.changes.find((item) => item.status !== "D" && !isTestChangedFile(item.path)) ??
    data.changes.find((item) => item.status !== "D") ??
    data.changes[0];
  const digest = destination?.digest;
  const anchored =
    digest &&
    data.changes.find(
      (item) =>
        pullRequestDiffPathMatches(digest, item.path) ||
        (item.oldPath && pullRequestDiffPathMatches(digest, item.oldPath)),
    );
  const folder = destination?.folder;
  return makePosition(
    changed,
    folder !== undefined
      ? ""
      : (destination?.path ??
          (anchored ? anchored.path : undefined) ??
          first?.path ??
          data.files.find((file) => /^readme\.md$/i.test(file)) ??
          data.files.find((file) => /\.[jt]s$/.test(file)) ??
          data.files[0] ??
          ""),
    destination?.line,
    1,
    destination?.mode,
  );
}

function Workbench({
  data,
  projectId,
  environmentId,
  threadRef,
  workspaceMutationId,
  workspaceRoot,
  visible,
  maximized,
  onRestore,
  onInsert,
  onOpenFile,
  onSwitch,
  onNavigateDestination,
  destination,
  navKey,
}: WorkspaceProps &
  Props & {
    navKey: string;
    onSwitch: (name: string) => void;
    onNavigateDestination: (next: DiffDestination) => void;
  }) {
  const gt = useGT();
  const view = useOwnerWindow();
  const backgroundThread = use(BackgroundThreadContext);
  const isMac = isMacPlatform(navigator.platform);
  const [, setHideTests] = useHideTestFiles();
  const workspace = { data, environmentId, projectId };
  const changed = new Map(data.changes.map((entry) => [entry.path, entry]));
  const changedPaths = new Set(changed.keys());
  function position(path: string, line?: number, column = 1, display?: DiffMode): WorkbenchTab {
    return makePosition(changed, path, line, column, display);
  }
  const threadKey = threadRef ? scopedThreadKey(threadRef) : null;
  const workspaceKey = `${environmentId}:${projectId}:${data.active}`;
  const recentFiles = useDiffPanelStore((state) => selectWorkspaceRecentFiles(state, workspaceKey));
  const recentLocations = useDiffPanelStore((state) =>
    selectWorkspaceRecentLocations(state, workspaceKey),
  );
  const pinnedChains = useDiffPanelStore((state) =>
    selectThreadPinnedReadingChains(state, threadRef),
  );
  const chainReveal = useDiffPanelStore((state) =>
    selectThreadReadingChainReveal(state, threadRef),
  );
  const folder = destination?.folder;
  const initial = resolveDestinationPosition(data, changed, destination);
  const defaultFileTab: "changes" | "files" =
    folder !== undefined ||
    initial.mode === "source" ||
    initial.mode === "preview" ||
    !data.changes.length
      ? "files"
      : "changes";
  const initialSidebarTab: WorkbenchSidebarTab =
    (destination?.sidebarTab === "chains" || (chainReveal !== null && folder === undefined)) &&
    pinnedChains.items.length > 0
      ? "chains"
      : (destination?.sidebarTab ?? defaultFileTab);
  const [tabs, setTabs] = useState<WorkbenchTab[]>(initial.path ? [initial] : []);
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const [selection, setActive] = useState<WorkbenchTab | null>(initial.path ? initial : null);
  const [jumpSeq, setJumpSeq] = useState(0);
  const [past, setPast] = useState<WorkbenchTab[]>([]);
  const [future, setFuture] = useState<WorkbenchTab[]>([]);
  const [lastFileTab, setLastFileTab] = useState<"changes" | "files">(defaultFileTab);
  const [sidebarTab, setSidebarTabState] = useState<WorkbenchSidebarTab>(initialSidebarTab);
  const treeSize = useResizableWidth(treeOptions);
  const [drawer, setDrawer] = useState(
    (folder !== undefined || initialSidebarTab === "chains") && !maximized,
  );
  const [folded, setFolded] = useState(false);
  const [everywhere, setEverywhere] = useState<{
    readonly tab: SearchEverywhereTab;
    readonly query: string;
    readonly session: number;
  } | null>(null);
  const [findInFiles, setFindInFiles] = useState<{
    readonly query: string;
    readonly session: number;
  } | null>(null);
  const [recentPopup, setRecentPopup] = useState<{
    readonly mode: RecentPopupMode;
    readonly changedOnly: boolean;
    readonly session: number;
  } | null>(null);
  const [findBarOpen, setFindBarOpen] = useState(false);
  const [findBarSeq, setFindBarSeq] = useState(0);
  const [findStepRequest, setFindStepRequest] = useState<{
    readonly delta: 1 | -1;
    readonly seq: number;
  }>({ delta: 1, seq: 0 });
  const [findBarState, setFindBarState] = useState<EditorFindState>({
    query: "",
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    inChanges: false,
  });
  const [treeReveal, setTreeReveal] = useState<
    { readonly path: string; readonly seq: number } | undefined
  >(undefined);
  const [lastNavKey, setLastNavKey] = useState(navKey);
  const [lastChainRevealSeq, setLastChainRevealSeq] = useState(chainReveal?.seq ?? 0);

  function selectSidebarTab(tab: WorkbenchSidebarTab) {
    setSidebarTabState(tab);
    if (tab !== "chains") {
      setLastFileTab(tab);
      if (threadRef) useDiffPanelStore.getState().dismissReadingChainReveal(threadRef);
    }
  }

  if (sidebarTab === "chains" && pinnedChains.items.length === 0) {
    setSidebarTabState(lastFileTab);
  }

  if (chainReveal && chainReveal.seq !== lastChainRevealSeq) {
    setLastChainRevealSeq(chainReveal.seq);
    if (pinnedChains.items.length > 0) {
      setSidebarTabState("chains");
      if (maximized) setFolded(false);
      else setDrawer(true);
    }
  }

  if (navKey !== lastNavKey) {
    setLastNavKey(navKey);
    const next = resolveDestinationPosition(data, changed, destination);
    if (destination?.sidebarTab === "chains" && pinnedChains.items.length > 0) {
      setSidebarTabState("chains");
      if (maximized) setFolded(false);
      else setDrawer(true);
    }
    if (next.path) {
      if (
        selection &&
        (selection.path !== next.path || (next.line !== undefined && selection.line !== next.line))
      ) {
        setPast((current) => [...current.slice(-99), selection]);
        setFuture([]);
      }
      setActive(next);
      setJumpSeq((n) => n + 1);
      setTabs((current) =>
        current.some((tab) => tab.path === next.path)
          ? current.map((tab) => (tab.path === next.path ? next : tab))
          : [...current, next],
      );
      if (next.mode === "source" || next.mode === "preview" || !data.changes.length) {
        setLastFileTab("files");
        if (sidebarTab !== "chains" && destination?.sidebarTab !== "chains") {
          setSidebarTabState("files");
        }
      }
    } else if (destination?.folder !== undefined) {
      setLastFileTab("files");
      setSidebarTabState("files");
      if (!maximized) setDrawer(true);
    }
  }
  const path = selection?.path ?? "";
  const tree = maximized ? !folded : drawer;
  const toggle = () => {
    if (maximized) setFolded(!folded);
    else setDrawer(!drawer);
  };
  const doc = useEnvironmentQuery(
    path
      ? client.document({ environmentId, input: { projectId, snapshot: data.snapshot, path } })
      : null,
  );
  const [retainedDoc, setRetainedDoc] = useState<{
    readonly path: string;
    readonly doc: WorkbenchDocument;
  } | null>(null);
  if (doc.data && (retainedDoc?.doc !== doc.data || retainedDoc.path !== path)) {
    setRetainedDoc({ path, doc: doc.data });
  }
  const activeDoc = doc.data ?? (retainedDoc?.path === path && !doc.error ? retainedDoc.doc : null);
  const hunks = activeDoc?.hunks ?? [];
  const active = selection && {
    ...selection,
    line: selection.line ?? (selection.mode === "review" ? hunks[0]?.first : undefined) ?? 1,
  };
  const activePath = active?.path ?? "";
  const activeLine = active?.line ?? 1;
  const activeColumn = active?.column ?? 1;
  const activeHead = activeDoc?.head;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist visited files and code locations into Recent Files / Recent Locations history.
  useEffect(() => {
    if (!activePath) return;
    const store = useDiffPanelStore.getState();
    store.recordRecentFile(workspaceKey, activePath);
    if (activeHead !== undefined) {
      const { snippetStart, snippet } = snippetAroundLine(activeHead, activeLine);
      store.recordRecentLocation(workspaceKey, {
        path: activePath,
        line: activeLine,
        column: activeColumn,
        snippetStart,
        snippet,
        time: Date.now(),
      });
    }
  }, [workspaceKey, activePath, activeLine, activeColumn, activeHead]);
  const repoRoot =
    workspaceRoot &&
    (data.services.length <= 1 ||
      workspaceRoot.endsWith("/" + data.active) ||
      workspaceRoot.endsWith("\\" + data.active))
      ? workspaceRoot
      : undefined;
  const activeIsMarkdown = active ? isMarkdownFile(active.path) : false;
  const labels: Record<DiffMode, string> = {
    preview: gt`Preview`,
    review: gt`In-Editor Review`,
    unified: gt`Unified Diff`,
    source: gt`Pure Source`,
  };
  const modes: readonly DiffMode[] = activeIsMarkdown
    ? ["preview", "review", "unified", "source"]
    : ["review", "unified", "source"];
  function select(next: WorkbenchTab, jump = false) {
    setActive(next);
    if (jump) setJumpSeq((n) => n + 1);
    setTabs((current) =>
      current.some((tab) => tab.path === next.path)
        ? current.map((tab) => (tab.path === next.path ? next : tab))
        : [...current, next],
    );
  }
  function navigate(next: WorkbenchTab, from = active) {
    if (onOpenFile && isRichPreviewOnlyFilePath(next.path)) {
      onOpenFile(projectPanelPath(next.path));
      return;
    }
    if (from) setPast([...past.slice(-99), from]);
    setFuture([]);
    select(next, true);
    if (!maximized) setDrawer(false);
  }
  function back(forward = false) {
    const list = forward ? future : past;
    const next = list.at(-1);
    if (!next) return;
    (forward ? setFuture : setPast)(list.slice(0, -1));
    if (active) (forward ? setPast : setFuture)((current) => [...current, active]);
    select(next, true);
    const targetFileTab =
      !changed.has(next.path) || next.mode === "source" || next.mode === "preview"
        ? "files"
        : "changes";
    setLastFileTab(targetFileTab);
    if (sidebarTab !== "chains") setSidebarTabState(targetFileTab);
  }
  function applyTabState(next: WorkbenchTabState<WorkbenchTab>) {
    setTabs([...next.tabs]);
    setPinned(next.pinned);
    setActive(next.active);
  }
  function selectInFileTree(file: string) {
    if (isTestChangedFile(file)) setHideTests(false);
    if (!changed.has(file)) selectSidebarTab("files");
    else if (!data.files.includes(file)) selectSidebarTab("changes");
    else if (sidebarTab === "chains") selectSidebarTab(lastFileTab);
    if (maximized) setFolded(false);
    else setDrawer(true);
    setTreeReveal((current) => ({ path: file, seq: (current?.seq ?? 0) + 1 }));
  }
  function openReadingChainStep(target: ReadingChainOpenTarget) {
    const mode: DiffMode =
      target.kind === "feature" ? "source" : changed.has(target.path) ? "review" : "source";
    const needsRepoSwitch =
      (target.service !== undefined && target.service !== data.active) ||
      (data.services.length > 1 &&
        !data.files.includes(target.path) &&
        data.services.some(({ name }) => target.path.startsWith(name + "/")));
    if (needsRepoSwitch) {
      onNavigateDestination({
        ...(target.service ? { service: target.service } : {}),
        path: target.path,
        line: target.line,
        mode,
        sidebarTab: "chains",
      });
      return;
    }
    navigate(position(target.path, target.line, 1, mode));
  }
  function step(next: boolean) {
    if (!active || !hunks.length) return;
    const hit = next
      ? (hunks.find((item) => item.first > active.line) ?? hunks[0])
      : (hunks.findLast((item) => item.first < active.line) ?? hunks.at(-1));
    if (hit)
      select(
        {
          ...active,
          mode: active.mode === "preview" ? "review" : active.mode,
          line: hit.first,
          column: 1,
        },
        true,
      );
  }
  function closeWorkbenchPopups() {
    setEverywhere(null);
    setFindInFiles(null);
    setRecentPopup(null);
  }
  function openSearchEverywhere(tab: SearchEverywhereTab, initialQuery?: string) {
    setFindInFiles(null);
    setRecentPopup(null);
    const seed = initialQuery !== undefined ? initialQuery : selectedWorkbenchText(view);
    setEverywhere((current) => ({
      tab,
      query: initialQuery !== undefined ? initialQuery : seed || current?.query || "",
      session: (current?.session ?? 0) + 1,
    }));
  }
  function openFindInFiles(initialQuery?: string) {
    setEverywhere(null);
    setRecentPopup(null);
    const seed = initialQuery !== undefined ? initialQuery : selectedWorkbenchText(view);
    setFindInFiles((current) => ({
      query: initialQuery !== undefined ? initialQuery : seed || current?.query || "",
      session: (current?.session ?? 0) + 1,
    }));
  }
  function openRecentPopup(mode: RecentPopupMode) {
    setEverywhere(null);
    setFindInFiles(null);
    setRecentPopup((current) => {
      if (current && current.mode === mode) {
        return { ...current, changedOnly: !current.changedOnly };
      }
      return {
        mode,
        changedOnly: false,
        session: (current?.session ?? 0) + 1,
      };
    });
  }
  function openFindInFile() {
    if (!active) return;
    closeWorkbenchPopups();
    if (active.mode === "preview") {
      select({
        ...active,
        mode: changed.has(active.path) ? "review" : "source",
      });
    }
    const seed = selectedWorkbenchText(view);
    if (seed) {
      setFindBarState((current) => ({
        ...current,
        query: current.regex ? seed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : seed,
      }));
    }
    setFindBarOpen(true);
    setFindBarSeq((n) => n + 1);
  }
  const hasWorkbenchPopupOpen = everywhere !== null || findInFiles !== null || recentPopup !== null;
  const onKeyDown = useEffectEvent((event: KeyboardEvent): boolean => {
    if (!visible || backgroundThread || event.defaultPrevented) return false;
    if (event.isComposing || event.keyCode === 229) return false;
    if (isInsideKeybindingCapture(event.target)) return false;
    const doc = view.document;
    const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const letter = event.key.toLowerCase();
    const inTerminal = isTerminalFocused(doc);
    const inWebview = doc.activeElement?.tagName.toLowerCase() === "webview";
    const externalModalOpen =
      isCommandPaletteOpen(view) ||
      isContextMenuOpen() ||
      doc.getElementById(FILE_PREVIEW_DIALOG_ID) !== null ||
      (!hasWorkbenchPopupOpen && doc.querySelector(WORKBENCH_NAV_BLOCKING_LAYERS) !== null);
    const inEditable = isEditableFocused(event.target) || isEditableFocused(doc.activeElement);
    const inOwnFindBar =
      event.target instanceof Element && event.target.closest("[data-workbench-find-bar]") !== null;
    const inChat = isFocusedInChatOrSidebar(doc);

    // ⌘← / ⌘→ and IDEA's ⌥⌘← / ⌥⌘→ navigate code history back and forward.
    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !event.shiftKey &&
      ((mod && !event.altKey) || (mod && event.altKey))
    ) {
      if (hasWorkbenchPopupOpen || externalModalOpen || inEditable || inTerminal || inWebview) {
        return false;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) back(event.key === "ArrowRight");
      return true;
    }

    if (inTerminal || inWebview || externalModalOpen) return false;

    // ⌘E: Recent Files (pressing again toggles Show changed only).
    if (mod && !event.shiftKey && !event.altKey && letter === "e") {
      if (inEditable && !recentPopup && !hasWorkbenchPopupOpen) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) openRecentPopup("files");
      return true;
    }

    // ⇧⌘E: Recent Locations (only when maximized, not in chat, or already open).
    if (mod && event.shiftKey && !event.altKey && letter === "e") {
      if (!recentPopup && ((inEditable && !hasWorkbenchPopupOpen) || (!maximized && inChat))) {
        return false;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) openRecentPopup("locations");
      return true;
    }

    // ⌘⇧F: OpenIDEA Find in Files (global text search with preview).
    if (mod && event.shiftKey && !event.altKey && letter === "f") {
      if (inEditable && !hasWorkbenchPopupOpen && !inOwnFindBar && !maximized && inChat) {
        return false;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) openFindInFiles();
      return true;
    }

    // ⌘F: OpenIDEA inline Find in File bar.
    if (mod && !event.shiftKey && !event.altKey && letter === "f") {
      if (hasWorkbenchPopupOpen) return false;
      if (!inOwnFindBar && (inEditable || (!maximized && inChat))) return false;
      if (!active) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) openFindInFile();
      return true;
    }

    // ⌘G / ⇧⌘G: next / previous match in the open Find in File bar.
    if (findBarOpen && mod && !event.altKey && letter === "g" && !hasWorkbenchPopupOpen) {
      if (!inOwnFindBar && inEditable) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      setFindStepRequest((current) => ({
        delta: event.shiftKey ? -1 : 1,
        seq: current.seq + 1,
      }));
      return true;
    }

    // ⇧⌘O (macOS) / Ctrl+Shift+N (Win/Linux): Go to File in Search Everywhere.
    if (mod && event.shiftKey && !event.altKey && letter === (isMac ? "o" : "n")) {
      if (!hasWorkbenchPopupOpen && (inEditable || (!maximized && inChat))) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) openSearchEverywhere("files");
      return true;
    }

    // ⌥⌘O (macOS) / Ctrl+Alt+Shift+N (Win/Linux): Go to Symbol in Search Everywhere.
    if (
      mod &&
      event.altKey &&
      (isMac
        ? !event.shiftKey && (letter === "o" || event.code === "KeyO")
        : event.shiftKey && (letter === "n" || event.code === "KeyN"))
    ) {
      if (!hasWorkbenchPopupOpen && inEditable) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) openSearchEverywhere("symbols");
      return true;
    }

    // ⌘B (File tree) and ⌘P (legacy Go to File shortcut).
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.repeat) {
      return false;
    }
    if (letter !== "b" && letter !== "p") return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (letter === "b") toggle();
    else openSearchEverywhere("files");
    return true;
  });
  const onDoubleShift = useEffectEvent(() => {
    if (!visible || backgroundThread) return;
    const doc = view.document;
    if (
      isEditableFocused(doc.activeElement) ||
      isTerminalFocused(doc) ||
      doc.activeElement?.tagName.toLowerCase() === "webview" ||
      isCommandPaletteOpen(view) ||
      isContextMenuOpen() ||
      doc.getElementById(FILE_PREVIEW_DIALOG_ID) !== null ||
      hasWorkbenchPopupOpen ||
      doc.querySelector(WORKBENCH_NAV_BLOCKING_LAYERS) !== null ||
      (!maximized && isFocusedInChatOrSidebar(doc))
    ) {
      return;
    }
    openSearchEverywhere("all");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Intercept workspace shortcuts (including Double-Shift Search Everywhere) before the host shell.
  useEffect(() => {
    if (!visible || backgroundThread) return;
    let shiftDownClean = false;
    let lastShiftTapAt = 0;
    const keyDown = (event: KeyboardEvent): boolean => {
      if (event.key === "Shift") {
        if (!event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
          shiftDownClean = true;
        } else {
          shiftDownClean = false;
          lastShiftTapAt = 0;
        }
        return false;
      }
      shiftDownClean = false;
      lastShiftTapAt = 0;
      return onKeyDown(event);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key !== "Shift" || !shiftDownClean) {
        shiftDownClean = false;
        return;
      }
      shiftDownClean = false;
      const now = performance.now();
      if (now - lastShiftTapAt <= DOUBLE_SHIFT_MAX_MS) {
        lastShiftTapAt = 0;
        onDoubleShift();
      } else {
        lastShiftTapAt = now;
      }
    };
    const resetShift = () => {
      shiftDownClean = false;
      lastShiftTapAt = 0;
    };
    const unregisterShortcuts = registerCommands({}, { view, capture: true, onKeyDown: keyDown });
    view.addEventListener("keyup", keyUp, true);
    view.addEventListener("blur", resetShift);
    view.addEventListener("pointerdown", resetShift, true);
    return () => {
      unregisterShortcuts();
      view.removeEventListener("keyup", keyUp, true);
      view.removeEventListener("blur", resetShift);
      view.removeEventListener("pointerdown", resetShift, true);
    };
  }, [visible, backgroundThread, view]);
  const sidebar = tree ? (
    <FileTree
      data={data}
      resizable={maximized}
      sidebarTab={sidebarTab}
      setSidebarTab={selectSidebarTab}
      threadKey={threadKey}
      pinnedChains={pinnedChains}
      chainReveal={chainReveal}
      onSelectChain={(chainId) => {
        if (threadRef) useDiffPanelStore.getState().selectPinnedReadingChain(threadRef, chainId);
      }}
      onUnpinChain={(chainId) => {
        if (threadRef) useDiffPanelStore.getState().unpinReadingChain(threadRef, chainId);
      }}
      onClearChains={() => {
        if (threadRef) useDiffPanelStore.getState().clearPinnedReadingChains(threadRef);
      }}
      onOpenChainStep={openReadingChainStep}
      path={path}
      activeLine={active?.line}
      folder={folder}
      revealRequest={treeReveal}
      onInsert={onInsert}
      onFile={(file) => navigate(position(file))}
      onHide={toggle}
      onSearch={() => openSearchEverywhere("all", "")}
      onFindInFiles={() => openFindInFiles("")}
      onRecentFiles={() => openRecentPopup("files")}
      onSwitch={(name) => {
        if (name !== data.active) onSwitch(name);
      }}
    />
  ) : null;
  return (
    <div
      data-diff-workbench
      data-diff-workbench-maximized={maximized ? "true" : undefined}
      tabIndex={-1}
      style={{ [RESIZABLE_WIDTH_PROPERTY]: treeSize.width + "px" } as CSSProperties}
      data-service={data.active}
      data-pr={data.pull?.number}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden outline-none"
    >
      {maximized && tree && (
        <>
          {sidebar}
          <WorkbenchDivider {...treeOptions} {...treeSize} />
        </>
      )}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          data-editor-header
          className="@container flex h-[40px] shrink-0 items-center gap-0.5 border-b border-border bg-muted/20 px-1"
        >
          {(!maximized || !tree) && (
            <Tool icon={FolderTree} label={gt`File tree (⌘B)`} onClick={toggle} />
          )}
          <Tool
            icon={ChevronLeft}
            label={gt`Back`}
            shortcut={isMac ? "⌘←" : "Ctrl+←"}
            disabled={!past.length}
            onClick={() => back()}
          />
          <Tool
            icon={ChevronRight}
            label={gt`Forward`}
            shortcut={isMac ? "⌘→" : "Ctrl+→"}
            disabled={!future.length}
            onClick={() => back(true)}
          />
          <EditorTabs
            environmentId={environmentId}
            repoRoot={repoRoot}
            tabs={tabs}
            pinned={pinned}
            changedPaths={changedPaths}
            activePath={path}
            activeLine={active?.line ?? 1}
            onSelect={(tab) => {
              if (tab.path !== path) navigate(tab);
            }}
            onTabsChange={applyTabState}
            onTogglePin={(next) => {
              setTabs([...next.tabs]);
              setPinned(next.pinned);
            }}
            onRevealInTree={selectInFileTree}
            onSearch={() => openSearchEverywhere("all", "")}
            onFindInFile={openFindInFile}
            onFindInFiles={() => openFindInFiles("")}
            onRecentFiles={() => openRecentPopup("files")}
            onInsert={onInsert}
          />
          <Tool
            icon={ArrowUp}
            label={gt`Previous change`}
            disabled={!hunks.length}
            onClick={() => step(false)}
          />
          <Tool
            icon={ArrowDown}
            label={gt`Next change`}
            disabled={!hunks.length}
            onClick={() => step(true)}
          />
          {active && activeIsMarkdown && (
            <Tool
              icon={active.mode === "preview" ? Code2 : Eye}
              label={
                active.mode === "preview" ? gt`Show markdown source` : gt`Show rendered markdown`
              }
              onClick={() =>
                select({
                  ...active,
                  mode:
                    active.mode === "preview"
                      ? changed.has(active.path)
                        ? "review"
                        : "source"
                      : "preview",
                })
              }
            />
          )}
          {active && (
            <Menu>
              <MenuTrigger
                aria-label={labels[active.mode]}
                render={
                  <button
                    type="button"
                    className="flex h-6 max-w-[36%] shrink-0 items-center gap-1 rounded px-1 text-2xs hover:bg-accent"
                  />
                }
              >
                <span className="truncate">{labels[active.mode]}</span>
                <ChevronDown className="size-3 shrink-0" />
              </MenuTrigger>
              <MenuPopup align="end">
                {modes.map((mode) => (
                  <MenuItem key={mode} onClick={() => select({ ...active, mode })}>
                    {labels[mode]}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
          <ThemeMenu />
          {maximized && <Restore onClick={onRestore} />}
        </header>
        {!maximized && drawer && (
          <div className="absolute inset-x-0 top-[40px] bottom-0 z-30 flex">
            <div className="bg-background shadow-lg">{sidebar}</div>
            <button
              type="button"
              className="flex-1"
              aria-label={gt`Dismiss file tree`}
              onClick={toggle}
            />
          </div>
        )}
        {active && activeDoc ? (
          active.mode === "preview" && activeIsMarkdown ? (
            <MarkdownPreview
              key={path}
              {...workspace}
              path={path}
              doc={activeDoc}
              threadRef={threadRef}
              repoRoot={repoRoot}
              workspaceMutationId={workspaceMutationId}
              onOpenWorkbenchFile={(targetPath, line) => navigate(position(targetPath, line))}
            />
          ) : (
            <Suspense fallback={null}>
              <Editor
                key={path}
                {...workspace}
                path={path}
                doc={activeDoc}
                mode={active.mode === "preview" ? "source" : active.mode}
                focus={{ line: active.line, column: active.column, jump: jumpSeq }}
                findBar={{
                  open: findBarOpen,
                  seq: findBarSeq,
                  stepRequest: findStepRequest,
                  state: findBarState,
                  onChange: (patch) => setFindBarState((current) => ({ ...current, ...patch })),
                  onClose: () => setFindBarOpen(false),
                }}
                onInsert={onInsert}
                onFind={(name) => openFindInFiles(name)}
                onPick={(hit, from) => {
                  setLastFileTab("files");
                  if (sidebarTab !== "chains") setSidebarTabState("files");
                  navigate(position(hit.path, hit.line, hit.column), {
                    ...active,
                    line: from.line,
                    column: from.column,
                  });
                }}
              />
            </Suspense>
          )
        ) : (
          <div className="m-auto p-4 text-center text-xs text-muted-foreground">
            {doc.error
              ? gt`File unavailable or too large to preview.`
              : active
                ? gt`Loading…`
                : gt`Choose a file to read`}
          </div>
        )}
      </section>
      {everywhere !== null && (
        <SearchEverywhere
          {...workspace}
          initialTab={everywhere.tab}
          initialQuery={everywhere.query}
          session={everywhere.session}
          recentFiles={recentFiles}
          onClose={() => setEverywhere(null)}
          onOpenFindInFiles={(nextQuery) => openFindInFiles(nextQuery)}
          onPick={(hit) => {
            setEverywhere(null);
            setLastFileTab("files");
            if (sidebarTab !== "chains") setSidebarTabState("files");
            navigate(position(hit.path, hit.line, hit.column));
          }}
        />
      )}
      {findInFiles !== null && (
        <FindInFiles
          {...workspace}
          initialQuery={findInFiles.query}
          currentPath={path}
          openPaths={tabs.map((tab) => tab.path)}
          recentFiles={recentFiles}
          session={findInFiles.session}
          onClose={() => setFindInFiles(null)}
          onPick={(hit) => {
            setLastFileTab("files");
            if (sidebarTab !== "chains") setSidebarTabState("files");
            navigate(position(hit.path, hit.line, hit.column));
          }}
        />
      )}
      {recentPopup !== null && (
        <RecentFilesPopup
          mode={recentPopup.mode}
          changedOnly={recentPopup.changedOnly}
          session={recentPopup.session}
          data={data}
          activePath={path}
          recentFiles={recentFiles}
          recentLocations={recentLocations}
          hasPinnedChains={pinnedChains.items.length > 0}
          onToggleChangedOnly={() =>
            setRecentPopup((current) =>
              current ? { ...current, changedOnly: !current.changedOnly } : null,
            )
          }
          onSwitchMode={(mode) =>
            setRecentPopup((current) => ({
              mode,
              changedOnly: false,
              session: (current?.session ?? 0) + 1,
            }))
          }
          onOpenFile={(targetPath) => {
            if (targetPath === path) return;
            const existing = tabs.find((tab) => tab.path === targetPath);
            navigate(existing ?? position(targetPath));
          }}
          onOpenLocation={(hit) => {
            navigate(position(hit.path, hit.line, hit.column));
          }}
          onRemoveRecentFile={(targetPath) => {
            useDiffPanelStore.getState().removeRecentFile(workspaceKey, targetPath);
            if (tabs.some((tab) => tab.path === targetPath)) {
              applyTabState(closeWorkbenchTab(tabs, pinned, path || null, targetPath));
            }
          }}
          onDismissLocation={(targetPath, line) =>
            useDiffPanelStore.getState().dismissRecentLocation(workspaceKey, targetPath, line)
          }
          onOpenSidebarTab={(nextTab) => {
            selectSidebarTab(nextTab);
            if (maximized) setFolded(false);
            else setDrawer(true);
          }}
          onOpenFindInFiles={() => openFindInFiles("")}
          onOpenSearchEverywhere={(nextTab, nextQuery) => openSearchEverywhere(nextTab, nextQuery)}
          onClose={() => setRecentPopup(null)}
        />
      )}
    </div>
  );
}
