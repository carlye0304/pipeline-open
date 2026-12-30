import type { DiffDestination } from "@t3tools/client-runtime/state/pipelineReadingPath";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CodeLocation,
  Inspection,
  ReadingChain,
  WorkbenchDocument,
  WorkspaceSnapshot,
} from "@t3tools/contracts/pipelineReadingPath";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { useDiffPanelStore } from "~/diffPanelStore";
import { isMacPlatform } from "~/lib/utils";
import { act, render } from "../../test/render";
import DiffPanel from "./DiffPanel";
import { COMPOSER_MENTION_DRAG_TYPE } from "./chat/composerMentionDrag";
import { client } from "./workbench/common";
import { ReadingChainCard } from "./workbench/ReadingChainCard";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const threadRef = { environmentId, threadId: ThreadId.make("review") };
const path = "src/price.ts";
const caller = "src/order.ts";
const head = [
  "export function price(qty: number) {",
  "  const tax = 2;",
  "  const cost = qty * 10;",
  "  return cost + tax;",
  "}",
].join("\n");
const doc: WorkbenchDocument = {
  head,
  base: head.replace("tax = 2", "tax = 1").replace("cost + tax", "cost"),
  hunks: [2, 4].map((first) => ({
    first,
    oldFirst: first,
    added: 1,
    removed: 1,
    additions: [],
    deletions: [],
  })),
};
const inspection: Inspection = {
  name: "price",
  titleSignature: "Function price(number)",
  declarationPath: path,
  signature: "function price(qty: number): number",
  documentation: "",
  engine: "TypeScript",
  definition: null,
  vision: [{ line: 1, column: 17, name: "price", count: 2, author: "Alex Chen" }],
  references: [
    {
      path: caller,
      line: 1,
      column: 10,
      snippet: 'import { price } from "./price";',
      imported: true,
      kind: "import",
    },
    {
      path: caller,
      line: 3,
      column: 15,
      snippet: "const total = price(2);",
      imported: false,
      kind: "call",
    },
    {
      path: "README.md",
      line: 1,
      column: 5,
      snippet: "Use price(qty)",
      imported: false,
      kind: "comment",
    },
  ],
};

function setup(multiple = false) {
  const stack = new DisposableStack();
  const services = [{ name: "careera", branch: "feature", pullNumber: 17 }];
  const roots: WorkspaceSnapshot["services"] = multiple
    ? [...services, { name: "api", branch: "main" }]
    : services;
  const workspace: WorkspaceSnapshot = {
    active: "careera",
    branch: "feature",
    pull: { number: 17, title: "Pricing" },
    baseRef: "main",
    mergeBase: "abc",
    head: "def",
    snapshot: "a".repeat(64),
    services: roots,
    files: [path, caller, "README.md", "api/local.ts", "docs/guide/book.pdf"],
    changes: [{ path, status: "M", add: 2, del: 2 }],
  };
  const main = Atom.make(AsyncResult.success(workspace));
  const api = Atom.make(
    AsyncResult.success<WorkspaceSnapshot>({
      ...workspace,
      active: "api",
      branch: "main",
      pull: null,
      snapshot: "b".repeat(64),
      files: ["index.ts", path],
      changes: [],
    }),
  );
  const file = Atom.make(AsyncResult.success(doc));
  const source = inspection.references
    .slice(0, 2)
    .map((hit) => hit.snippet)
    .join("\n\n");
  const other = Atom.make(
    AsyncResult.success<WorkbenchDocument>({ head: source, base: source, hunks: [] }),
  );
  const info = Atom.make(AsyncResult.success(inspection));
  const emptySearch = Atom.make(AsyncResult.success<readonly CodeLocation[]>([]));
  stack.use(
    vi
      .spyOn(client, "workspace")
      .mockImplementation(({ input }) => (input.service === "api" ? api : main)),
  );
  stack.use(
    vi
      .spyOn(client, "document")
      .mockImplementation(({ input }) => (input.path === path ? file : other)),
  );
  stack.use(vi.spyOn(client, "inspect").mockReturnValue(info));
  stack.use(vi.spyOn(client, "search").mockReturnValue(emptySearch));
  useDiffPanelStore.setState({
    recentFilesByWorkspaceKey: {},
    recentLocationsByWorkspaceKey: {},
    searchHistoryByKind: {},
  });
  const key = "pipeline:code-theme";
  const previous = localStorage.getItem(key);
  stack.defer(() => {
    useDiffPanelStore.setState({
      recentFilesByWorkspaceKey: {},
      recentLocationsByWorkspaceKey: {},
      searchHistoryByKind: {},
    });
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  });
  return stack;
}

function panel(
  destination?: DiffDestination,
  overrides: Partial<React.ComponentProps<typeof DiffPanel>> = {},
) {
  return (
    <div className="flex h-screen w-screen flex-col">
      <DiffPanel
        threadRef={threadRef}
        environmentId={environmentId}
        projectId={projectId}
        workspaceMutationId={null}
        visible
        maximized
        onRestore={vi.fn()}
        destination={destination}
        reveal={1}
        onInsert={undefined}
        {...overrides}
      />
    </div>
  );
}

function editorAt(file: string, line: number) {
  return vi.waitFor(() => {
    const editor = document.querySelector("[data-workbench-editor]");
    expect(editor?.getAttribute("data-workbench-editor")).toBe(file);
    expect(editor?.getAttribute("data-line")).toBe(String(line));
  });
}

it("reviews changed files with aligned line numbers, hunk navigation, Base and composer references", async () => {
  using _queries = setup();
  const onInsert = vi.fn(() => true);
  await using screen = await render(panel({ path: caller, mode: "source" }, { onInsert }));
  await editorAt(caller, 1);
  expect(screen.container.querySelector("[data-service-root]")).toBeNull();
  const header = screen.container.querySelector("[data-tree-header]")!;
  expect(header.textContent).toBe("");
  expect(header.querySelectorAll('[role="tab"] svg')).toHaveLength(2);
  await expect
    .element(screen.getByRole("tab", { name: "Files" }))
    .toHaveAttribute("aria-selected", "true");
  await screen.getByRole("tab", { name: "Changes" }).click();
  const row = screen.getByRole("button", { name: /price\.ts/ });
  const dataTransfer = new DataTransfer();
  row.element().dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
  const link = serializeComposerFileLink(path);
  expect(dataTransfer.getData("text/plain")).toBe(link);
  expect(dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toBe(link);
  await screen.getByRole("button", { name: "Reference file", exact: true }).click();
  expect(onInsert).toHaveBeenCalledExactlyOnceWith(link);
  onInsert.mockClear();
  await editorAt(caller, 1);
  await row.click();
  await editorAt(path, 2);
  await expect.element(screen.getByRole("button", { name: "In-Editor Review" })).toBeVisible();
  await screen.getByRole("button", { name: "Next change" }).click();
  await editorAt(path, 4);
  await screen.getByRole("button", { name: "Previous change" }).click();
  await editorAt(path, 2);
  const edges = [...screen.container.querySelectorAll("[data-source-line] [data-line-number]")].map(
    (number) => number.getBoundingClientRect().right,
  );
  expect(edges).toHaveLength(5);
  expect(Math.max(...edges) - Math.min(...edges)).toBe(0);
  await screen.getByRole("button", { name: "Show base at line 2" }).click();
  expect(screen.container.querySelector("[data-base-peek]")?.textContent).toContain(
    "const tax = 1;",
  );
  await screen.getByRole("button", { name: "Reference line 2" }).click();
  expect(onInsert).toHaveBeenCalledExactlyOnceWith(serializeComposerFileLink(path + ":2"));
});

it("reveals a folder in the compact tree and sends documents to their preview", async () => {
  using _queries = setup();
  const onOpenFile = vi.fn();
  await using screen = await render(
    panel({ folder: "docs/guide" }, { maximized: false, onOpenFile }),
  );
  await expect
    .element(screen.getByRole("tab", { name: "Files" }))
    .toHaveAttribute("aria-selected", "true");
  for (const name of ["docs", "guide"]) {
    const row = screen.getByRole("button", { name, exact: true });
    await expect.element(row).toHaveAttribute("aria-expanded", "true");
    expect(row.element().getAttribute("draggable")).toBe("false");
  }
  await screen.getByRole("button", { name: /book\.pdf/ }).click();
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("docs/guide/book.pdf");
});

it("switches mounted repositories and resolves service prefixes only for missing paths", async () => {
  using _queries = setup(true);
  await using screen = await render(panel());
  await editorAt(path, 2);
  const root = () => screen.container.querySelector("[data-service-root]")?.textContent;
  expect(root()).toBe("careera");
  await screen.getByRole("button", { name: "Switch repository" }).click();
  await page.getByRole("menuitem", { name: /api/ }).click();
  await editorAt("index.ts", 1);
  expect(root()).toBe("api");
  await screen.rerender(panel({ path: "api/local.ts", mode: "source" }));
  await editorAt("api/local.ts", 1);
  expect(root()).toBe("careera");
  await screen.rerender(panel({ path: "api/" + path, line: 1, mode: "review" }));
  await editorAt(path, 1);
  expect(root()).toBe("api");
});

it("filters Code Vision usages and follows an occurrence with Back and Forward", async () => {
  using _queries = setup();
  await using screen = await render(panel());
  await editorAt(path, 2);
  const vision = screen.getByRole("button", { name: "Show usages" });
  const line = screen.container.querySelector('[data-source-line="1"]')!;
  expect(line.contains(vision.element())).toBe(true);
  expect(line.textContent).toContain("Alex Chen");
  expect(vision.element().getBoundingClientRect().left).toBeGreaterThan(
    line.querySelector('[data-symbol="price"]')!.getBoundingClientRect().right,
  );
  await vision.click();
  const popup = screen.getByRole("dialog", { name: "Usages" });
  await expect.element(popup).toBeVisible();
  const title = popup.getByText("Function price(number)");
  const imports = popup.getByRole("button", { name: "Show import statements" });
  const list = popup.getByRole("listbox");
  expect(title.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    imports.element().getBoundingClientRect().top,
  );
  expect(imports.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    list.element().getBoundingClientRect().top,
  );
  await imports.click();
  await popup.getByRole("button", { name: "Show comments and docs" }).click();
  await expect.element(imports).toHaveAttribute("aria-pressed", "false");
  await popup.getByRole("option", { name: "2 usages were filtered out" }).click();
  await expect.element(imports).toHaveAttribute("aria-pressed", "true");
  await popup.getByRole("button", { name: "All Places" }).click();
  await page.getByRole("menuitem", { name: "Changed Files" }).click();
  await popup.getByRole("option", { name: "3 usages were filtered out" }).click();
  await expect.element(popup.getByRole("button", { name: "All Places" })).toBeVisible();
  await popup.getByRole("option", { name: /total/ }).click();
  await editorAt(caller, 3);
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await editorAt(path, 1);
  await screen.getByRole("button", { name: "Forward", exact: true }).click();
  await editorAt(caller, 3);

  const isMac = isMacPlatform(navigator.platform);
  const dispatchNav = (
    key: "ArrowLeft" | "ArrowRight",
    target: EventTarget = window,
    extra: Partial<KeyboardEventInit> = {},
  ) => {
    const event = new KeyboardEvent("keydown", {
      key,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    target.dispatchEvent(event);
    return event;
  };

  // Primary modifier + Left/Right navigates code history back and forward.
  expect(dispatchNav("ArrowLeft").defaultPrevented).toBe(true);
  await editorAt(path, 1);
  expect(dispatchNav("ArrowRight").defaultPrevented).toBe(true);
  await editorAt(caller, 3);

  // Editable inputs and focused terminals keep their own cursor movement.
  const input = document.createElement("input");
  document.body.append(input);
  try {
    input.focus();
    expect(dispatchNav("ArrowLeft", input).defaultPrevented).toBe(false);
    await editorAt(caller, 3);
  } finally {
    input.remove();
  }

  const terminal = document.createElement("div");
  terminal.dataset.terminalOwner = "drawer";
  terminal.tabIndex = 0;
  document.body.append(terminal);
  try {
    terminal.focus();
    expect(dispatchNav("ArrowLeft", terminal).defaultPrevented).toBe(false);
    await editorAt(caller, 3);
  } finally {
    terminal.remove();
  }

  // Extra modifiers (e.g. Shift) do not trigger history navigation.
  expect(dispatchNav("ArrowLeft", window, { shiftKey: true }).defaultPrevented).toBe(false);
  await editorAt(caller, 3);
});

it("persists editor themes independently of the app appearance", async () => {
  using _queries = setup();
  await using screen = await render(panel());
  await editorAt(path, 2);
  const appearance = document.documentElement.className;
  const trigger = screen.getByRole("button", { name: "Code theme" });
  expect(trigger.element().hasAttribute("data-code-theme-trigger")).toBe(true);
  await trigger.click();
  await page.getByRole("menuitem", { name: "IntelliJ Dark" }).click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector('[data-code-theme="intellij-dark"]')).not.toBeNull(),
  );
  expect(localStorage.getItem("pipeline:code-theme")).toBe("intellij-dark");
  await trigger.click();
  await page.getByRole("menuitem", { name: "IntelliJ Light" }).click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector('[data-code-theme="intellij-light"]')).not.toBeNull(),
  );
  expect(localStorage.getItem("pipeline:code-theme")).toBe("intellij-light");
  expect(document.documentElement.className).toBe(appearance);
});

it("offers restore but never queries a repository without a project", async () => {
  using _queries = setup();
  const onRestore = vi.fn();
  await using screen = await render(panel(undefined, { projectId: null, onRestore }));
  await expect.element(screen.getByText("Choose a project to inspect code.")).toBeVisible();
  await screen.getByRole("button", { name: "Restore panel" }).click();
  expect(onRestore).toHaveBeenCalledOnce();
  await screen.rerender(panel(undefined, { projectId: null, maximized: false }));
  expect(screen.container.querySelector("button")).toBeNull();
  expect(client.workspace).not.toHaveBeenCalled();
});

it("supports tab pinning, context menu actions, and middle-click close", async () => {
  using _queries = setup();
  const onInsert = vi.fn(() => true);
  await using screen = await render(panel({ path, mode: "review" }, { onInsert }));
  await editorAt(path, 2);
  await screen.getByRole("tab", { name: "Files" }).click();
  await screen.getByRole("button", { name: /README\.md/ }).click();
  await editorAt("README.md", 1);
  await screen.getByRole("button", { name: /order\.ts/ }).click();
  await editorAt(caller, 1);

  const tabPaths = () =>
    [...screen.container.querySelectorAll("[data-editor-tab]")].map((el) =>
      el.getAttribute("data-editor-tab"),
    );
  expect(tabPaths()).toEqual([path, "README.md", caller]);

  // Pin README.md via context menu -> moves to front and survives Close Unmodified Tabs.
  screen.container
    .querySelector('[data-editor-tab="README.md"]')!
    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await page.getByRole("menuitem", { name: "Pin Tab" }).click();
  expect(tabPaths()).toEqual(["README.md", path, caller]);

  // Add to Agent Context from tab context menu.
  screen.container
    .querySelector(`[data-editor-tab="${caller}"]`)!
    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await page.getByRole("menuitem", { name: "Add to Agent Context" }).click();
  expect(onInsert).toHaveBeenCalledExactlyOnceWith(serializeComposerFileLink(caller));

  // Close Unmodified Tabs keeps pinned README.md and modified src/price.ts, closes src/order.ts.
  screen.container
    .querySelector(`[data-editor-tab="${path}"]`)!
    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await page.getByRole("menuitem", { name: "Close Unmodified Tabs" }).click();
  expect(tabPaths()).toEqual(["README.md", path]);

  // Middle-click closes src/price.ts.
  await act(() => {
    screen.container
      .querySelector(`[data-editor-tab="${path}"]`)!
      .dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
  });
  expect(tabPaths()).toEqual(["README.md"]);
});

it("keeps tree scroll on folder toggle, jumps editor instantly, and preserves workbench across revisions", async () => {
  const stack = new DisposableStack();
  const manyFiles = [
    ...Array.from({ length: 30 }, (_, i) => `a-top/file-${String(i).padStart(2, "0")}.ts`),
    ...Array.from({ length: 40 }, (_, i) => `m-mid/file-${String(i).padStart(2, "0")}.ts`),
    "z-last/target.ts",
  ];
  const workspace: WorkspaceSnapshot = {
    active: "careera",
    branch: "main",
    pull: null,
    baseRef: "main",
    mergeBase: "abc",
    head: "def",
    snapshot: "c".repeat(64),
    services: [{ name: "careera", branch: "main" }],
    files: manyFiles,
    changes: [],
  };
  const longCode = Array.from(
    { length: 220 },
    (_, i) => `export const line${i + 1} = ${i + 1};`,
  ).join("\n");
  const workspaceAtom = Atom.make(AsyncResult.success(workspace));
  const docAtom = Atom.make(
    AsyncResult.success<WorkbenchDocument>({ head: longCode, base: longCode, hunks: [] }),
  );
  const infoAtom = Atom.make(AsyncResult.success(inspection));
  stack.use(vi.spyOn(client, "workspace").mockReturnValue(workspaceAtom));
  stack.use(vi.spyOn(client, "document").mockReturnValue(docAtom));
  stack.use(vi.spyOn(client, "inspect").mockReturnValue(infoAtom));
  using _cleanup = stack;

  await using screen = await render(
    panel(
      { path: "z-last/target.ts", line: 160, mode: "source" },
      { workspaceMutationId: "rev-1" },
    ),
  );
  await editorAt("z-last/target.ts", 160);

  // Instant jump: viewport is already scrolled down to line 160 immediately.
  const editorScroller = screen.container.querySelector("[data-workbench-editor]")!;
  expect(editorScroller.scrollTop).toBeGreaterThan(2000);
  expect(screen.container.querySelector('[data-source-line="160"]')).not.toBeNull();

  // Scroll the file tree back to the top and expand a folder above the opened file: must not jump back down.
  const treeScroller = screen.container.querySelector("[data-workbench-tree] .overflow-auto")!;
  treeScroller.scrollTop = 0;
  treeScroller.dispatchEvent(new Event("scroll"));
  await screen.getByRole("button", { name: "a-top", exact: true }).click();
  expect(treeScroller.scrollTop).toBe(0);

  // Open a second tab and bump workspaceMutationId: workbench stays mounted with no Loading repository flash.
  await screen.getByRole("button", { name: /file-00\.ts/ }).click();
  await editorAt("a-top/file-00.ts", 1);
  await screen.rerender(
    panel(
      { path: "z-last/target.ts", line: 160, mode: "source" },
      { workspaceMutationId: "rev-2" },
    ),
  );
  expect(screen.container.textContent).not.toContain("Loading repository");
  expect(screen.container.querySelectorAll("[data-editor-tab]")).toHaveLength(2);
});

it("renders Markdown files in preview by default and toggles to source", async () => {
  const stack = new DisposableStack();
  const markdown = [
    "---",
    "title: Guide",
    "---",
    "# Welcome",
    "",
    "Read **carefully**.",
    "",
    "| Col | Val |",
    "| --- | --- |",
    "| A | 1 |",
  ].join("\n");
  const workspace: WorkspaceSnapshot = {
    active: "careera",
    branch: "main",
    pull: null,
    baseRef: "main",
    mergeBase: "abc",
    head: "def",
    snapshot: "d".repeat(64),
    services: [{ name: "careera", branch: "main" }],
    files: ["README.md"],
    changes: [],
  };
  stack.use(
    vi.spyOn(client, "workspace").mockReturnValue(Atom.make(AsyncResult.success(workspace))),
  );
  stack.use(
    vi
      .spyOn(client, "document")
      .mockReturnValue(
        Atom.make(
          AsyncResult.success<WorkbenchDocument>({ head: markdown, base: markdown, hunks: [] }),
        ),
      ),
  );
  stack.use(
    vi.spyOn(client, "inspect").mockReturnValue(Atom.make(AsyncResult.success(inspection))),
  );
  using _cleanup = stack;

  await using screen = await render(panel({ path: "README.md" }));
  await editorAt("README.md", 1);
  expect(screen.container.querySelector("[data-workbench-markdown]")).not.toBeNull();
  await expect.element(screen.getByRole("heading", { name: "Welcome" })).toBeVisible();
  expect(screen.container.querySelector("table")).not.toBeNull();
  expect(screen.container.textContent).not.toContain("title: Guide");

  await screen.getByRole("button", { name: "Show markdown source" }).click();
  await vi.waitFor(() =>
    expect(
      screen.container.querySelector("[data-workbench-editor]")?.getAttribute("data-mode"),
    ).toBe("source"),
  );
  expect(screen.container.querySelector('[data-source-line="4"]')?.textContent).toContain(
    "# Welcome",
  );

  await screen.getByRole("button", { name: "Show rendered markdown" }).click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-workbench-markdown]")).not.toBeNull(),
  );
});

it("pins reading chains to the review sidebar with multi-chain switching and unpin fallback", async () => {
  using queries = setup();
  queries.defer(() => {
    useDiffPanelStore.getState().removeThread(threadRef);
  });

  const chainA: ReadingChain = {
    kind: "feature",
    slices: [
      {
        label: "Chain A",
        title: "Pricing flow",
        steps: [
          {
            symbol: "price()",
            kind: "function",
            path,
            line: 1,
            children: [{ symbol: "total", kind: "call", path: caller, line: 3 }],
          },
        ],
      },
    ],
  };
  const chainB: ReadingChain = {
    kind: "pr",
    slices: [
      {
        label: "Chain B",
        title: "Docs guide",
        steps: [{ symbol: "Usage", kind: "section", path: "README.md", line: 1 }],
      },
    ],
  };

  await using screen = await render(
    <div className="flex h-screen w-screen">
      <div className="flex min-w-0 flex-1 flex-col">
        <DiffPanel
          threadRef={threadRef}
          environmentId={environmentId}
          projectId={projectId}
          workspaceMutationId={null}
          visible
          maximized
          onRestore={vi.fn()}
          destination={{ path, mode: "review" }}
          reveal={1}
          onInsert={undefined}
        />
      </div>
      <div className="w-80 shrink-0 overflow-auto p-2" data-test-cards>
        <ReadingChainCard chain={chainA} threadRef={threadRef} />
        <ReadingChainCard chain={chainB} threadRef={threadRef} />
      </div>
    </div>,
  );
  await editorAt(path, 2);

  // No pinned chains yet -> only Changes and Files tabs exist.
  expect(screen.container.querySelector('[data-workbench-tab="chains"]')).toBeNull();
  await expect
    .element(screen.getByRole("tab", { name: "Changes" }))
    .toHaveAttribute("aria-selected", "true");

  // Pin Chain A from the right chat card -> docks into the 3rd sidebar tab.
  const cards = screen.container.querySelector("[data-test-cards]")!;
  const pinButtons = () => [
    ...cards.querySelectorAll<HTMLButtonElement>("[data-reading-chain-pin-button]"),
  ];
  pinButtons()[0]!.click();

  const chainsTab = screen.getByRole("tab", { name: "Reading chains" });
  await expect.element(chainsTab).toHaveAttribute("aria-selected", "true");
  expect(screen.container.querySelector("[data-reading-chain-tab-badge]")).toBeNull();
  expect(screen.container.querySelector("[data-reading-chain-switcher]")).toBeNull();
  expect(screen.container.querySelector("[data-workbench-reading-chains]")?.textContent).toContain(
    "Pricing flow",
  );

  // Jump via docked step, verify Back stays on Reading chains, and test Collapse + Locate.
  const sidebar = screen.container.querySelector("[data-workbench-reading-chains]")!;
  sidebar.querySelector<HTMLButtonElement>(`[data-chain-step="${caller}"]`)!.click();
  await editorAt(caller, 3);
  await expect
    .element(screen.getByRole("tab", { name: "Reading chains" }))
    .toHaveAttribute("aria-selected", "true");
  expect(sidebar.querySelector(`[data-chain-step="${caller}"]`)?.getAttribute("aria-current")).toBe(
    "true",
  );

  await screen.getByRole("button", { name: "Collapse All" }).click();
  expect(
    sidebar
      .querySelector('[data-chain-slice="0"] .workbench-collapsible')
      ?.getAttribute("data-open"),
  ).toBe("false");
  await screen.getByRole("button", { name: "Locate Current Step" }).click();
  expect(
    sidebar
      .querySelector('[data-chain-slice="0"] .workbench-collapsible')
      ?.getAttribute("data-open"),
  ).toBe("true");

  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await editorAt(path, 2);
  await expect
    .element(screen.getByRole("tab", { name: "Reading chains" }))
    .toHaveAttribute("aria-selected", "true");

  // Pin Chain B -> badge shows 2, header upgrades to dropdown switcher (2/2).
  pinButtons()[1]!.click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-reading-chain-tab-badge]")?.textContent).toBe("2"),
  );
  const switcher = screen.getByRole("button", { name: "Switch pinned reading chain" });
  await expect.element(switcher).toBeVisible();
  expect(switcher.element().textContent).toContain("2/2");

  // Switch back to Chain A from dropdown.
  await switcher.click();
  await page.getByRole("menuitem", { name: /Chain A · Pricing flow/ }).click();
  await vi.waitFor(() => expect(switcher.element().textContent).toContain("1/2"));

  // Clicking the pinned icon on Card B toggles it unpinned -> drops back to Chain A without switcher or badge.
  expect(pinButtons()[1]!.getAttribute("aria-pressed")).toBe("true");
  pinButtons()[1]!.click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-reading-chain-switcher]")).toBeNull(),
  );
  expect(screen.container.querySelector("[data-reading-chain-tab-badge]")).toBeNull();
  expect(pinButtons()[1]!.getAttribute("aria-pressed")).toBe("false");

  // Unpin Chain A from the sidebar -> removes 3rd tab and returns to previous tab (Changes).
  await screen.getByRole("button", { name: "Unpin reading chain" }).first().click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector('[data-workbench-tab="chains"]')).toBeNull(),
  );
  await expect
    .element(screen.getByRole("tab", { name: "Changes" }))
    .toHaveAttribute("aria-selected", "true");
});

it("supports OpenIDEA Find in File (⌘F), Find in Files (⌘⇧F), and Search Everywhere (⇧⇧ / ⌥⌘O)", async () => {
  using _queries = setup();
  const isMac = isMacPlatform(navigator.platform);
  const textHits: readonly CodeLocation[] = [
    {
      path: caller,
      line: 3,
      column: 15,
      endColumn: 20,
      snippet: "const total = price(2);",
      imported: false,
    },
    {
      path,
      line: 1,
      column: 17,
      endColumn: 22,
      snippet: "export function price(qty: number) {",
      imported: false,
    },
  ];
  const symbolHits: readonly CodeLocation[] = [
    {
      path,
      line: 1,
      column: 17,
      endColumn: 22,
      snippet: "export function price(qty: number) {",
      imported: false,
      symbolName: "price",
      symbolKind: "Function",
    },
  ];
  const textAtom = Atom.make(AsyncResult.success(textHits));
  const symAtom = Atom.make(AsyncResult.success(symbolHits));
  const searchSpy = vi
    .spyOn(client, "search")
    .mockImplementation(({ input }) => (input.mode === "symbols" ? symAtom : textAtom));

  await using screen = await render(panel({ path, mode: "review" }));
  await editorAt(path, 2);

  const pressMod = (
    key: string,
    extra: Partial<KeyboardEventInit> = {},
    target: EventTarget = window,
  ) => {
    const event = new KeyboardEvent("keydown", {
      key,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    target.dispatchEvent(event);
    return event;
  };

  // 1. Find in File (⌘F): counts matches, highlights active occurrence, steps with Enter/⌘G, validates regex.
  expect(pressMod("f").defaultPrevented).toBe(true);
  await expect.element(screen.getByRole("search", { name: "Find in file" })).toBeVisible();
  const findInput = screen.getByRole("textbox", { name: "Find" });
  await findInput.fill("tax");
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-find-count]")?.textContent).toBe("1/2"),
  );
  expect(
    screen.container
      .querySelector('[data-source-line="2"]')
      ?.querySelector('[data-find-match="active"]')?.textContent,
  ).toBe("tax");

  // ⌘G steps to the second occurrence on line 4.
  expect(pressMod("g", {}, findInput.element()).defaultPrevented).toBe(true);
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-find-count]")?.textContent).toBe("2/2"),
  );
  expect(
    screen.container
      .querySelector('[data-source-line="4"]')
      ?.querySelector('[data-find-match="active"]')?.textContent,
  ).toBe("tax");

  // Regex toggle reports invalid patterns cleanly, and Escape closes the bar.
  await screen.getByRole("button", { name: "Regex" }).click();
  await findInput.fill("[bad");
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-find-count]")?.textContent).toBe("Bad regex"),
  );
  await act(() => {
    findInput
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
  });
  expect(screen.container.querySelector("[data-workbench-find-bar]")).toBeNull();

  // 2. Find in Files (⌘⇧F): shows results + live code preview, Directory tab defaults to current folder, Enter opens hit.
  expect(pressMod("f", { shiftKey: true }).defaultPrevented).toBe(true);
  const findDialog = page.getByRole("dialog", { name: "Find in Files" });
  await expect.element(findDialog).toBeVisible();
  const globalInput = findDialog.getByRole("textbox", { name: "Text to find" });
  await globalInput.fill("price");
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-find-in-files-status]")?.textContent).toContain(
      "2 matches in 2 files",
    ),
  );
  expect(screen.container.querySelector("[data-workbench-code-preview]")?.textContent).toContain(
    "const total = price(2);",
  );
  await findDialog.getByRole("tab", { name: "Directory" }).click();
  await expect.element(findDialog.getByRole("textbox", { name: "Directory" })).toHaveValue("src");
  await findDialog.getByRole("tab", { name: "In Project" }).click();
  await act(() => {
    globalInput.element().focus();
    globalInput
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
  });
  await editorAt(caller, 3);
  expect(screen.container.querySelector("[data-find-in-files]")).toBeNull();

  // 3. Search Everywhere via Double Shift (⇧⇧): empty All tab lists Recent Files, Tab cycles to Files, supports file:line.
  const tapShift = () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Shift", bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Shift", bubbles: true, cancelable: true }),
    );
  };
  await act(() => {
    tapShift();
    tapShift();
  });
  const seDialog = page.getByRole("dialog", { name: "Search Everywhere" });
  await expect.element(seDialog).toBeVisible();
  await expect
    .element(seDialog.getByRole("tab", { name: "All" }))
    .toHaveAttribute("aria-selected", "true");
  expect(seDialog.element().textContent).toContain("Recent Files");
  const seInput = seDialog.getByRole("combobox", { name: "Search query" });
  await act(() => {
    seInput
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  });
  await expect
    .element(seDialog.getByRole("tab", { name: "Files" }))
    .toHaveAttribute("aria-selected", "true");
  await seInput.fill("price:4");
  await act(() => {
    seInput
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
  });
  await editorAt(path, 4);
  expect(screen.container.querySelector("[data-search-everywhere]")).toBeNull();

  // 4. Go to Symbol (⌥⌘O on macOS / Ctrl+Alt+Shift+N elsewhere), including macOS Option+O dead-char key ("ø").
  searchSpy.mockClear();
  expect(
    pressMod(isMac ? "ø" : "n", {
      code: isMac ? "KeyO" : "KeyN",
      altKey: true,
      shiftKey: !isMac,
    }).defaultPrevented,
  ).toBe(true);
  const symDialog = page.getByRole("dialog", { name: "Search Everywhere" });
  await expect
    .element(symDialog.getByRole("tab", { name: "Symbols" }))
    .toHaveAttribute("aria-selected", "true");
  const symInput = symDialog.getByRole("combobox", { name: "Search query" });
  await symInput.fill("price");
  await vi.waitFor(() =>
    expect(searchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ mode: "symbols", query: "price" }),
      }),
    ),
  );
  await symDialog.getByRole("button", { name: "Preview" }).click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-workbench-code-preview]")).not.toBeNull(),
  );
  await act(() => {
    symInput
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
  });
  await editorAt(path, 1);
  expect(screen.container.querySelector("[data-search-everywhere]")).toBeNull();
});

it("supports OpenIDEA Recent Files (⌘E) and Recent Locations (⇧⌘E) with speed search and changed-only toggle", async () => {
  using _queries = setup();
  const isMac = isMacPlatform(navigator.platform);
  await using screen = await render(panel({ path, mode: "review" }));
  await editorAt(path, 2);

  // Visit src/order.ts and README.md so MRU order is [README.md, src/order.ts, src/price.ts].
  await screen.getByRole("tab", { name: "Files" }).click();
  await screen.getByRole("button", { name: /order\.ts/ }).click();
  await editorAt(caller, 1);
  await screen.getByRole("button", { name: /README\.md/ }).click();
  await editorAt("README.md", 1);

  const pressMod = (key: string, extra: Partial<KeyboardEventInit> = {}) => {
    const event = new KeyboardEvent("keydown", {
      key,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
      ...extra,
    });
    window.dispatchEvent(event);
    return event;
  };

  // ⌘E preselects the previously visited file (src/order.ts) so ⌘E + Enter toggles between last two files.
  expect(pressMod("e").defaultPrevented).toBe(true);
  const recentDialog = page.getByRole("dialog", { name: "Recent Files" });
  await expect.element(recentDialog).toBeVisible();
  expect(
    recentDialog
      .element()
      .querySelector(`[data-recent-file="${caller}"]`)
      ?.getAttribute("aria-selected"),
  ).toBe("true");
  const filterInput = recentDialog.getByRole("textbox", { name: "Filter recent files" });
  await act(() => {
    filterInput
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
  });
  await editorAt(caller, 1);

  // Pressing ⌘E again while open toggles Show changed only -> shows only src/price.ts.
  expect(pressMod("e").defaultPrevented).toBe(true);
  await expect.element(page.getByRole("dialog", { name: "Recent Files" })).toBeVisible();
  expect(pressMod("e").defaultPrevented).toBe(true);
  const changedDialog = page.getByRole("dialog", { name: "Recently Changed Files" });
  await expect.element(changedDialog).toBeVisible();
  expect(changedDialog.element().querySelectorAll("[data-recent-file]")).toHaveLength(1);
  expect(changedDialog.element().querySelector(`[data-recent-file="${path}"]`)).not.toBeNull();

  // Turn Show changed only back off, type an unmatched speed-search query, and press Enter -> Search Everywhere (Files).
  expect(pressMod("e").defaultPrevented).toBe(true);
  const reopenedInput = page.getByRole("textbox", { name: "Filter recent files" });
  await reopenedInput.fill("missing-file");
  await expect
    .element(page.getByText("No matching recent files. Press Enter to search all files."))
    .toBeVisible();
  await act(() => {
    reopenedInput
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
  });
  expect(screen.container.querySelector("[data-recent-files-popup]")).toBeNull();
  const seDialog = page.getByRole("dialog", { name: "Search Everywhere" });
  await expect.element(seDialog).toBeVisible();
  await expect
    .element(seDialog.getByRole("tab", { name: "Files" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(seDialog.getByRole("combobox", { name: "Search query" }))
    .toHaveValue("missing-file");
  await act(() => {
    seDialog
      .getByRole("combobox", { name: "Search query" })
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
  });

  // ⇧⌘E opens Recent Locations with snippet cards; pressing ⇧⌘E again filters to changed locations and Enter jumps.
  expect(pressMod("e", { shiftKey: true }).defaultPrevented).toBe(true);
  const locDialog = page.getByRole("dialog", { name: "Recent Locations" });
  await expect.element(locDialog).toBeVisible();
  expect(locDialog.element().querySelectorAll("[data-recent-location]").length).toBeGreaterThan(1);
  expect(pressMod("e", { shiftKey: true }).defaultPrevented).toBe(true);
  const changedLocDialog = page.getByRole("dialog", { name: "Recently Changed Locations" });
  await expect.element(changedLocDialog).toBeVisible();
  expect(
    changedLocDialog.element().querySelector(`[data-recent-location="${path}:2"]`),
  ).not.toBeNull();
  const locInput = changedLocDialog.getByRole("textbox", { name: "Filter recent locations" });
  await act(() => {
    locInput
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
  });
  await editorAt(path, 2);
});
