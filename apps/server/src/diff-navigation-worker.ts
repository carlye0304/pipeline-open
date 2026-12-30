// oxlint-disable effecttsgo/node-builtin-import -- TypeScript's synchronous compiler host runs entirely inside this Node worker.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeWorkerThreads from "node:worker_threads";
import ts from "typescript";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import type {
  CodeLocation,
  Inspection,
  InspectRequest,
  SearchRequest,
} from "@t3tools/contracts/pipelineReadingPath";
import type { NavigationMessage } from "./pipeline/readingPath/navigation.ts";

type Workspace = NonNullable<NavigationMessage["workspace"]>;
const workspaces = new Map<string, Workspace>();
const supported = /\.[cm]?[jt]sx?$/i;
const searchable =
  /\.(?:[cm]?[jt]sx?|jsonc?|py|go|rs|java|kt|swift|wxml|wxss|html?|css|s[ac]ss|vue|svelte|rb|php|sql|mdx?|markdown|rst|adoc|txt|ya?ml|toml|sh|c|cpp|h|cs|xml|graphql|proto)$/i;
const slash = (path: string) => path.split(NodePath.sep).join("/");
const libDir = NodePath.dirname(ts.getDefaultLibFilePath({}));
function nodeAt(node: ts.Node, position: number): ts.Node {
  const child = node.forEachChild((entry) =>
    entry.pos <= position && position < entry.end ? entry : undefined,
  );
  return child ? nodeAt(child, position) : node;
}

function describeSymbol(identifier: ts.Node, checker: ts.TypeChecker) {
  const node = identifier.parent;
  if (!node || !ts.isIdentifier(identifier)) return {};
  const name = identifier.text;
  const callable = ts.isVariableDeclaration(node) && node.initializer ? node.initializer : node;
  if (
    ts.isFunctionDeclaration(callable) ||
    ts.isMethodDeclaration(callable) ||
    ts.isMethodSignature(callable) ||
    ts.isArrowFunction(callable) ||
    ts.isFunctionExpression(callable)
  ) {
    const symbolKind =
      ts.isMethodDeclaration(callable) || ts.isMethodSignature(callable) ? "Method" : "Function";
    const types = callable.parameters.map((param) => {
      const type = param.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(param));
      return type.replace(/\s+/g, " ").slice(0, 60);
    });
    return {
      symbolKind,
      titleSignature: symbolKind + " " + name + "(" + types.join(", ").slice(0, 140) + ")",
    };
  }
  const symbolKind = ts.isClassDeclaration(node)
    ? "Class"
    : ts.isInterfaceDeclaration(node)
      ? "Interface"
      : ts.isTypeAliasDeclaration(node)
        ? "Type"
        : ts.isEnumDeclaration(node)
          ? "Enum"
          : ts.isVariableDeclaration(node) && node.parent.flags & ts.NodeFlags.Const
            ? "Const"
            : "Variable";
  return { symbolKind, titleSignature: symbolKind + " " + name };
}

function usageKind(node: ts.Node, entry: ts.ReferencedSymbolEntry): CodeLocation["kind"] {
  if (entry.isInString) return "read";
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isImportDeclaration(parent) || ts.isImportEqualsDeclaration(parent)) return "import";
    if (ts.isExportDeclaration(parent) || ts.isExportAssignment(parent)) return "export";
    if (ts.isTypeNode(parent)) return "type";
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.expression.end === node.end
    )
      return "call";
    if (ts.isStatement(parent)) break;
  }
  return entry.isWriteAccess ? "write" : "read";
}

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_CACHED_FILE_CHARS = 256 * 1024;
const MAX_INDEX_CHARS = 80_000_000;
const GRAM4_BUCKETS = 1 << 19;
const GRAM4_MASK = GRAM4_BUCKETS - 1;
const SATURATED_BUCKET_LIMIT = 1024;
const MAX_POSTING_ARRAYS = 262_144;
const MAX_POSTING_ENTRIES = 12_000_000;
const REBUILD_POSTINGS_THRESHOLD = 256;
const SATURATED: number[] = [];
const SMALL_WORKSPACE_STAT_LIMIT = 250;
const MAX_LANGUAGE_SERVICES = 3;
const SMALL_TS_PROJECT_LIMIT = 400;
const MAX_PINNED_ROOT_FILES = 32;
const MAX_AMBIENT_DTS_FILES = 64;
const MAX_REFERENCE_CANDIDATE_FILES = 250;
const IDENTIFIER_CHAR = /[\p{L}\d_$]/u;
const HAS_NON_ASCII = /[^\x00-\x7f]/;
const NON_ASCII_CWL = /[\p{Changes_When_Lowercased}--[\x00-\x7f]]/v;
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function hasExactIdentifier(text: string, query: string): boolean {
  if (!query) return false;
  let pos = text.indexOf(query);
  while (pos >= 0) {
    const leftBlocked = pos > 0 && IDENTIFIER_CHAR.test(text[pos - 1]!);
    const rightBlocked =
      pos + query.length < text.length && IDENTIFIER_CHAR.test(text[pos + query.length]!);
    if (!leftBlocked && !rightBlocked) return true;
    pos = text.indexOf(query, pos + query.length);
  }
  return false;
}

function moduleStemForPath(repoPath: string): string {
  const withoutExt = repoPath.replace(/\.[^./]+$/, "");
  const base = NodePath.posix.basename(withoutExt);
  if (base === "index") {
    const parent = NodePath.posix.basename(NodePath.posix.dirname(withoutExt));
    return parent && parent !== "." ? parent : "";
  }
  return base;
}

function hasDefaultExportModifier(node: ts.Node | undefined): boolean {
  for (let current = node; current; current = current.parent) {
    if (ts.isExportAssignment(current)) return true;
    if (ts.canHaveModifiers(current)) {
      const modifiers = ts.getModifiers(current);
      if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
        return true;
      }
    }
    if (ts.isStatement(current)) break;
  }
  return false;
}

function readDecodedFile(file: string): string | undefined {
  let buf: Buffer;
  try {
    buf = NodeFS.readFileSync(file);
  } catch {
    return undefined;
  }
  if (buf.length === 0) return "";
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8");
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const evenLen = (buf.length - 2) & ~1;
    const swapped = Buffer.from(buf.subarray(2, 2 + evenLen));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return buf.toString("utf8");
}

function foldAscii(code: number) {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function gram4Hash(c0: number, c1: number, c2: number, c3: number) {
  let h = Math.imul(((c0 * 37 + c1) * 37 + c2) | 0, 37) + c3;
  h ^= h >>> 16;
  return h & GRAM4_MASK;
}

function escapeRegExp(text: string) {
  return text.replace(REGEXP_SPECIAL, "\\$&");
}

function pushSorted(list: number[], value: number): boolean {
  const len = list.length;
  if (len === 0 || list[len - 1]! < value) {
    list.push(value);
    return true;
  }
  let lo = 0;
  let hi = len - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const current = list[mid]!;
    if (current === value) return false;
    if (current < value) lo = mid + 1;
    else hi = mid - 1;
  }
  list.splice(lo, 0, value);
  return true;
}

function intersectSorted(a: readonly number[], b: readonly number[]): number[] {
  const result: number[] = [];
  if (a.length === 0 || b.length === 0) return result;
  if (a.length * 8 < b.length) {
    let lo = 0;
    for (let i = 0; i < a.length; i++) {
      const target = a[i]!;
      let hi = b.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const val = b[mid]!;
        if (val === target) {
          result.push(target);
          lo = mid + 1;
          break;
        }
        if (val < target) lo = mid + 1;
        else hi = mid - 1;
      }
      if (lo >= b.length) break;
    }
    return result;
  }
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const va = a[i]!;
    const vb = b[j]!;
    if (va === vb) {
      result.push(va);
      i++;
      j++;
    } else if (va < vb) {
      i++;
    } else {
      j++;
    }
  }
  return result;
}

let releaseActiveSearchIndex: (() => void) | null = null;

function project(workspace: Workspace) {
  const { cwd, files } = workspace;
  const allowed = new Set(files);
  const changed = new Set(workspace.changed);
  const relative = (file: string) => slash(NodePath.relative(cwd, file));
  const absolute = (file: string) => NodePath.join(cwd, file);
  function isCanonicalDir(dir: string, dirCache?: Map<string, boolean>) {
    if (dirCache) {
      const cached = dirCache.get(dir);
      if (cached !== undefined) return cached;
    }
    let ok = false;
    try {
      ok = NodeFS.realpathSync(dir) === dir;
    } catch {
      ok = false;
    }
    dirCache?.set(dir, ok);
    return ok;
  }
  function lstatReadable(file: string, dirCache?: Map<string, boolean>): NodeFS.Stats | null {
    try {
      const stat = NodeFS.lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
      return isCanonicalDir(NodePath.dirname(file), dirCache) ? stat : null;
    } catch {
      return null;
    }
  }
  function readable(file: string) {
    const name = relative(file);
    if (
      !allowed.has(name) &&
      !(NodePath.dirname(file) === libDir && /^lib.*\.d\.ts$/.test(NodePath.basename(file))) &&
      !(/^node_modules\//.test(name) && /(?:\.d\.[cm]?ts|\/package\.json)$/.test(name))
    )
      return false;
    return lstatReadable(file) !== null;
  }
  function read(file: string) {
    if (!readable(file)) return undefined;
    return ts.sys.readFile(file);
  }
  let supportedAbsolute: string[] | undefined;
  let nestedConfigDirs: string[] | undefined;
  interface LanguageSession {
    readonly service: ts.LanguageService;
    readonly ensureFile: (file: string) => void;
    readonly prepareReferences: (
      file: string,
      currentPath: string,
      queries: readonly string[],
      moduleStem?: string,
    ) => void;
    readonly dispose: () => void;
  }
  const services = new Map<string, LanguageSession>();
  function getNestedConfigDirs() {
    if (nestedConfigDirs) return nestedConfigDirs;
    nestedConfigDirs = [];
    for (const f of files) {
      if (f === "tsconfig.json" || f.endsWith("/tsconfig.json")) {
        nestedConfigDirs.push(NodePath.dirname(absolute(f)));
      }
    }
    return nestedConfigDirs;
  }
  function language(path: string): LanguageSession {
    const file = absolute(path);
    const config = ts.findConfigFile(NodePath.dirname(file), readable);
    const root = config ? NodePath.dirname(config) : cwd;
    const cached = services.get(root);
    if (cached) {
      services.delete(root);
      services.set(root, cached);
      return cached;
    }
    supportedAbsolute ??= files.filter((f) => supported.test(f)).map(absolute);
    const raw = config ? ts.readConfigFile(config, read).config : undefined;
    // Parse compiler options, `extends`, and explicit `files` without eagerly scanning the entire
    // monorepo; roots are added lazily per inspected file so large workspaces stay within heap limits.
    const parsed = ts.parseJsonConfigFileContent(
      raw ?? {},
      {
        useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
        readFile: read,
        fileExists: readable,
        readDirectory: () => [],
      },
      root,
      { allowJs: true, noEmit: true },
      config,
    );
    const rootPrefix = root.endsWith(NodePath.sep) ? root : root + NodePath.sep;
    const childPrefixes = getNestedConfigDirs()
      .filter((dir) => dir !== root && dir.startsWith(rootPrefix))
      .map((dir) => (dir.endsWith(NodePath.sep) ? dir : dir + NodePath.sep));
    const scopedFiles = supportedAbsolute.filter(
      (full) =>
        full.startsWith(rootPrefix) &&
        !childPrefixes.some((childPrefix) => full.startsWith(childPrefix)),
    );
    const ambientDts = [
      ...new Set([
        ...parsed.fileNames.filter((f) => /\.d\.[cm]?ts$/i.test(f) && readable(f)),
        ...scopedFiles.filter((f) => /\.d\.[cm]?ts$/i.test(f) && !isTestChangedFile(relative(f))),
      ]),
    ].slice(0, MAX_AMBIENT_DTS_FILES);
    const pinnedRoots = new Set<string>();
    let referenceRoots: readonly string[] = [];
    const host: ts.LanguageServiceHost = {
      getCompilationSettings: () => parsed.options,
      getCurrentDirectory: () => root,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      getScriptFileNames: () => {
        if (referenceRoots.length === 0) {
          return ambientDts.length === 0
            ? [...pinnedRoots]
            : [...new Set([...ambientDts, ...pinnedRoots])];
        }
        return [...new Set([...ambientDts, ...pinnedRoots, ...referenceRoots])];
      },
      getScriptVersion: (name) => String(ts.sys.getModifiedTime?.(name)?.getTime() ?? 0),
      getScriptSnapshot: (name) => {
        const text = read(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      readFile: read,
      fileExists: readable,
    };
    const service = ts.createLanguageService(host);
    function ensureFile(targetFile: string) {
      if (pinnedRoots.has(targetFile)) {
        pinnedRoots.delete(targetFile);
        pinnedRoots.add(targetFile);
        return;
      }
      if (pinnedRoots.size > 0 && service.getProgram()?.getSourceFile(targetFile)) {
        return;
      }
      pinnedRoots.add(targetFile);
      while (pinnedRoots.size > MAX_PINNED_ROOT_FILES) {
        const oldest = pinnedRoots.values().next().value;
        if (!oldest) break;
        pinnedRoots.delete(oldest);
      }
    }
    function prepareReferences(
      targetFile: string,
      currentPath: string,
      queries: readonly string[],
      moduleStem?: string,
    ) {
      ensureFile(targetFile);
      if (scopedFiles.length <= SMALL_TS_PROJECT_LIMIT) {
        referenceRoots = scopedFiles;
        return;
      }
      referenceRoots = findCandidateTsFiles(
        queries,
        rootPrefix,
        currentPath,
        MAX_REFERENCE_CANDIDATE_FILES,
        moduleStem,
      );
    }
    const session: LanguageSession = {
      service,
      ensureFile,
      prepareReferences,
      dispose: () => service.dispose(),
    };
    services.set(root, session);
    if (services.size > MAX_LANGUAGE_SERVICES) {
      const oldest = services.keys().next().value!;
      services.get(oldest)?.dispose();
      services.delete(oldest);
    }
    return session;
  }
  function location(
    path: string,
    line: number,
    column: number,
    text: string,
    usage?: CodeLocation["kind"],
  ): CodeLocation {
    const kind =
      usage ??
      (/\.(?:mdx?|markdown|rst|txt|adoc)$/i.test(path) ||
      /^\s*(?:\/\/|#|\/\*|\*|<!--|--)/.test(text)
        ? "comment"
        : /^\s*(?:import\b|from\b|use\b|.*\brequire\s*\()/.test(text)
          ? "import"
          : /^\s*export\s*[{*]/.test(text)
            ? "export"
            : /^[\p{L}\d_$]+\s*\(/u.test(text.slice(column - 1))
              ? "call"
              : "read");
    const offset = Math.max(0, column - 121);

    return {
      path,
      line,
      column,
      snippet: text.slice(offset, offset + 360).trim(),
      imported: kind === "import" || kind === "export",
      kind,
      inTests: isTestChangedFile(path),
    };
  }

  type PostingEntry = number | number[] | undefined;

  interface SearchIndex {
    readonly paths: string[];
    readonly absolutes: string[];
    readonly idByPath: Map<string, number>;
    readonly knownDirs: Set<string>;
    readonly changedIds: number[];
    readonly allIds: number[];
    readonly rawTexts: (string | undefined)[];
    readonly isAscii: Uint8Array;
    readonly unsearchable: Uint8Array;
    readonly stamps: Float64Array;
    readonly sizes: Float64Array;
    readonly postings: PostingEntry[];
    readonly seenStamp: Uint16Array;
    readonly dirtyIds: Set<number>;
    watcher: NodeFS.FSWatcher | null;
    watchActive: boolean;
    needsFullRefresh: boolean;
    seenGen: number;
    cachedChars: number;
    postingArrays: number;
    postingEntries: number;
    reindexedCount: number;
  }

  let searchIndex: SearchIndex | null = null;

  function indexFileGrams(idx: SearchIndex, id: number, text: string, initialBuild: boolean) {
    const hasNonAsciiCwl = NON_ASCII_CWL.test(text);
    idx.isAscii[id] = hasNonAsciiCwl ? 0 : 1;
    const source = hasNonAsciiCwl ? text.toLowerCase() : text;
    const len = source.length;
    if (len < 4) return;
    let gen = idx.seenGen + 1;
    if (gen >= 65_535) {
      idx.seenStamp.fill(0);
      gen = 1;
    }
    idx.seenGen = gen;
    const seen = idx.seenStamp;
    const postings = idx.postings;
    let c0 = foldAscii(source.charCodeAt(0));
    let c1 = foldAscii(source.charCodeAt(1));
    let c2 = foldAscii(source.charCodeAt(2));
    for (let i = 3; i < len; i++) {
      const c3 = foldAscii(source.charCodeAt(i));
      if (c3 === 10) {
        if (i + 3 >= len) break;
        c0 = foldAscii(source.charCodeAt(i + 1));
        c1 = foldAscii(source.charCodeAt(i + 2));
        c2 = foldAscii(source.charCodeAt(i + 3));
        i += 3;
        continue;
      }
      if (c0 !== 10 && c1 !== 10 && c2 !== 10) {
        const key = gram4Hash(c0, c1, c2, c3);
        if (seen[key] !== gen) {
          seen[key] = gen;
          const entry = postings[key];
          if (entry === SATURATED) {
            // Saturated common 4-gram; skipped during intersection.
          } else if (entry === undefined) {
            postings[key] = id;
          } else if (typeof entry === "number") {
            if (entry !== id) {
              if (
                idx.postingArrays >= MAX_POSTING_ARRAYS ||
                idx.postingEntries + 2 > MAX_POSTING_ENTRIES
              ) {
                postings[key] = SATURATED;
              } else {
                postings[key] = entry < id ? [entry, id] : [id, entry];
                idx.postingArrays++;
                idx.postingEntries += 2;
              }
            }
          } else if (
            entry.length >= SATURATED_BUCKET_LIMIT ||
            idx.postingEntries + 1 > MAX_POSTING_ENTRIES
          ) {
            idx.postingArrays--;
            idx.postingEntries -= entry.length;
            postings[key] = SATURATED;
          } else if (initialBuild) {
            entry.push(id);
            idx.postingEntries++;
          } else if (pushSorted(entry, id)) {
            idx.postingEntries++;
          }
        }
      }
      c0 = c1;
      c1 = c2;
      c2 = c3;
    }
  }

  function rebuildPostings(idx: SearchIndex, dirCache: Map<string, boolean>) {
    idx.postings.fill(undefined);
    idx.postingArrays = 0;
    idx.postingEntries = 0;
    idx.reindexedCount = 0;
    for (let id = 0; id < idx.paths.length; id++) {
      if (idx.stamps[id] === -1) continue;
      const text = idx.rawTexts[id] ?? loadAndIndexFile(idx, id, true, undefined, dirCache, false);
      if (text) indexFileGrams(idx, id, text, true);
    }
  }

  function loadAndIndexFile(
    idx: SearchIndex,
    id: number,
    initialBuild = false,
    preStat?: NodeFS.Stats | null,
    dirCache?: Map<string, boolean>,
    forceReload = false,
  ) {
    const file = idx.absolutes[id]!;
    const stat = preStat !== undefined ? preStat : lstatReadable(file, dirCache);
    if (!stat) {
      const prev = idx.rawTexts[id];
      if (prev !== undefined) {
        idx.cachedChars -= prev.length;
        idx.rawTexts[id] = undefined;
      }
      if (!initialBuild && idx.stamps[id]! >= 0) idx.reindexedCount++;
      idx.stamps[id] = -1;
      idx.sizes[id] = -1;
      return undefined;
    }
    const unchanged =
      !forceReload && idx.stamps[id] === stat.mtimeMs && idx.sizes[id] === stat.size;
    if (unchanged) {
      if (idx.unsearchable[id] === 1) return undefined;
      const cached = idx.rawTexts[id];
      if (cached !== undefined) return cached;
    }
    const text = readDecodedFile(file);
    if (text === undefined) {
      idx.stamps[id] = -1;
      idx.sizes[id] = -1;
      idx.unsearchable[id] = 0;
      return undefined;
    }
    if (!text || text.includes("\0")) {
      const prev = idx.rawTexts[id];
      if (prev !== undefined) {
        idx.cachedChars -= prev.length;
        idx.rawTexts[id] = undefined;
      }
      if (!unchanged && !initialBuild && idx.stamps[id]! >= 0 && idx.unsearchable[id] === 0) {
        idx.reindexedCount++;
      }
      idx.unsearchable[id] = 1;
      idx.stamps[id] = stat.mtimeMs;
      idx.sizes[id] = stat.size;
      return undefined;
    }
    if (unchanged) return text;
    idx.unsearchable[id] = 0;
    const prev = idx.rawTexts[id];
    if (prev !== undefined) idx.cachedChars -= prev.length;
    if (text.length <= MAX_CACHED_FILE_CHARS && idx.cachedChars + text.length <= MAX_INDEX_CHARS) {
      idx.rawTexts[id] = text;
      idx.cachedChars += text.length;
    } else {
      idx.rawTexts[id] = undefined;
    }
    const hadPrevious = idx.stamps[id]! >= 0;
    idx.stamps[id] = stat.mtimeMs;
    idx.sizes[id] = stat.size;
    if (!initialBuild && hadPrevious) idx.reindexedCount++;
    indexFileGrams(idx, id, text, initialBuild);
    return text;
  }

  function clearSearchIndex() {
    if (!searchIndex) return;
    searchIndex.watcher?.close();
    searchIndex = null;
  }

  function ensureSearchIndex(dirCache: Map<string, boolean>): SearchIndex {
    if (searchIndex) return searchIndex;
    releaseActiveSearchIndex?.();
    releaseActiveSearchIndex = clearSearchIndex;
    const paths: string[] = [];
    const absolutes: string[] = [];
    const idByPath = new Map<string, number>();
    const knownDirs = new Set<string>();
    const changedIds: number[] = [];
    const allIds: number[] = [];
    for (const path of files) {
      if (!searchable.test(path)) continue;
      const id = paths.length;
      paths.push(path);
      absolutes.push(absolute(path));
      idByPath.set(path, id);
      allIds.push(id);
      if (changed.has(path)) changedIds.push(id);
      let slashAt = path.lastIndexOf("/");
      while (slashAt > 0) {
        const dir = path.slice(0, slashAt);
        if (knownDirs.has(dir)) break;
        knownDirs.add(dir);
        slashAt = dir.lastIndexOf("/");
      }
    }
    const idx: SearchIndex = {
      paths,
      absolutes,
      idByPath,
      knownDirs,
      changedIds,
      allIds,
      rawTexts: new Array<string | undefined>(paths.length),
      isAscii: new Uint8Array(paths.length),
      unsearchable: new Uint8Array(paths.length),
      stamps: new Float64Array(paths.length).fill(-2),
      sizes: new Float64Array(paths.length).fill(-2),
      postings: new Array<PostingEntry>(GRAM4_BUCKETS),
      seenStamp: new Uint16Array(GRAM4_BUCKETS),
      dirtyIds: new Set(),
      watcher: null,
      watchActive: false,
      needsFullRefresh: false,
      seenGen: 0,
      cachedChars: 0,
      postingArrays: 0,
      postingEntries: 0,
      reindexedCount: 0,
    };
    try {
      const watcher = NodeFS.watch(cwd, { recursive: true }, (event, filename) => {
        if (!filename) {
          idx.needsFullRefresh = true;
          idx.watchActive = false;
          return;
        }
        const rel = slash(String(filename)).replace(/\/+$/, "");
        const id = idx.idByPath.get(rel);
        if (id !== undefined) {
          idx.dirtyIds.add(id);
          return;
        }
        if (idx.knownDirs.has(rel)) {
          const prefix = rel + "/";
          for (let i = 0; i < idx.paths.length; i++) {
            if (idx.paths[i]!.startsWith(prefix)) idx.dirtyIds.add(i);
          }
        }
      });
      watcher.on("error", () => {
        idx.needsFullRefresh = true;
        idx.watchActive = false;
      });
      watcher.unref?.();
      idx.watcher = watcher;
      idx.watchActive = true;
    } catch {
      idx.watchActive = false;
    }
    for (let id = 0; id < paths.length; id++) {
      loadAndIndexFile(idx, id, true, undefined, dirCache, false);
    }
    searchIndex = idx;
    return idx;
  }

  function refreshBeforeSearch(
    idx: SearchIndex,
    changedOnly: boolean,
    dirCache: Map<string, boolean>,
  ) {
    if (changedOnly) {
      for (const id of idx.changedIds) {
        const force = idx.dirtyIds.delete(id);
        loadAndIndexFile(idx, id, false, undefined, dirCache, force);
      }
      return;
    }
    if (
      idx.paths.length <= SMALL_WORKSPACE_STAT_LIMIT ||
      !idx.watchActive ||
      idx.needsFullRefresh
    ) {
      idx.needsFullRefresh = false;
      for (let id = 0; id < idx.paths.length; id++) {
        const force = idx.dirtyIds.delete(id);
        loadAndIndexFile(idx, id, false, undefined, dirCache, force);
      }
      idx.dirtyIds.clear();
    } else {
      if (idx.dirtyIds.size > 0) {
        const dirty = [...idx.dirtyIds];
        idx.dirtyIds.clear();
        for (const id of dirty) {
          loadAndIndexFile(idx, id, false, undefined, dirCache, true);
        }
      }
      if (idx.changedIds.length <= SMALL_WORKSPACE_STAT_LIMIT) {
        for (const id of idx.changedIds) {
          loadAndIndexFile(idx, id, false, undefined, dirCache, false);
        }
      }
    }
    if (idx.reindexedCount >= REBUILD_POSTINGS_THRESHOLD) {
      rebuildPostings(idx, dirCache);
    }
  }

  function selectCandidates(
    idx: SearchIndex,
    lowerQuery: string,
    changedOnly: boolean,
    bypassIndex: boolean,
  ): readonly number[] {
    if (bypassIndex || lowerQuery.length < 4) return changedOnly ? idx.changedIds : idx.allIds;
    const lists: (readonly number[])[] = [];
    const seen = new Set<readonly number[]>();
    if (changedOnly) {
      if (idx.changedIds.length === 0) return [];
      lists.push(idx.changedIds);
      seen.add(idx.changedIds);
    }
    const postings = idx.postings;
    let c0 = foldAscii(lowerQuery.charCodeAt(0));
    let c1 = foldAscii(lowerQuery.charCodeAt(1));
    let c2 = foldAscii(lowerQuery.charCodeAt(2));
    for (let i = 3; i < lowerQuery.length; i++) {
      const c3 = foldAscii(lowerQuery.charCodeAt(i));
      const entry = postings[gram4Hash(c0, c1, c2, c3)];
      if (entry === undefined) return [];
      if (typeof entry === "number") {
        lists.push([entry]);
      } else if (entry !== SATURATED) {
        if (entry.length === 0) return [];
        if (!seen.has(entry)) {
          seen.add(entry);
          lists.push(entry);
        }
      }
      c0 = c1;
      c1 = c2;
      c2 = c3;
    }
    if (lists.length === 0) return changedOnly ? idx.changedIds : idx.allIds;
    if (lists.length === 1) return lists[0]!;
    lists.sort((a, b) => a.length - b.length);
    let current = lists[0]!;
    for (let i = 1; i < lists.length; i++) {
      current = intersectSorted(current, lists[i]!);
      if (current.length === 0) return [];
    }
    return current;
  }

  function searchInFile(
    path: string,
    text: string,
    isAscii: boolean,
    exact: boolean,
    query: string,
    regex: RegExp | null,
    mode: "text" | "identifier" | "supplemental",
    rows: CodeLocation[],
  ): boolean {
    const commentsOnly = mode === "supplemental" && supported.test(path);
    const scanner = commentsOnly
      ? ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text)
      : null;
    if (regex && isAscii) {
      regex.lastIndex = 0;
      let match = regex.exec(text);
      if (!match) return false;
      let lineNo = 1;
      let countedUntil = 0;
      while (match) {
        const pos = match.index;
        const lineStart = pos === 0 ? 0 : text.lastIndexOf("\n", pos - 1) + 1;
        while (countedUntil < lineStart) {
          const nl = text.indexOf("\n", countedUntil);
          if (nl < 0 || nl >= lineStart) break;
          lineNo++;
          countedUntil = nl + 1;
        }
        const rawEnd = text.indexOf("\n", pos);
        const lineEnd = rawEnd < 0 ? text.length : rawEnd;
        const line = text.slice(lineStart, lineEnd);
        const col = pos - lineStart;
        rows.push(location(path, lineNo, col + 1, line));
        if (rows.length === 300) return true;
        if (lineEnd >= text.length) break;
        regex.lastIndex = lineEnd + 1;
        match = regex.exec(text);
      }
      return false;
    }
    const haystack = exact ? text : text.toLowerCase();
    let pos = haystack.indexOf(query);
    if (pos < 0) return false;
    if (!exact && haystack.length !== text.length) {
      let offset = 0;
      for (const [index, line] of text.split("\n").entries()) {
        const start = offset;
        offset += line.length + 1;
        const lower = line.toLowerCase();
        for (
          let col = lower.indexOf(query);
          col >= 0;
          col = lower.indexOf(query, col + query.length)
        ) {
          if (scanner) {
            while (scanner.getTextPos() <= start + col) scanner.scan();
            const token = scanner.getToken();
            if (
              token !== ts.SyntaxKind.SingleLineCommentTrivia &&
              token !== ts.SyntaxKind.MultiLineCommentTrivia
            )
              continue;
          }
          rows.push(location(path, index + 1, col + 1, line, scanner ? "comment" : undefined));
          if (rows.length === 300) return true;
          break;
        }
      }
      return false;
    }
    let lineNo = 1;
    let countedUntil = 0;
    let curLineStart = -1;
    let curLineEnd = -1;
    let curLine = "";
    while (pos >= 0) {
      const boundaryBlocked =
        exact &&
        ((pos > 0 && IDENTIFIER_CHAR.test(text[pos - 1]!)) ||
          (pos + query.length < text.length && IDENTIFIER_CHAR.test(text[pos + query.length]!)));
      if (boundaryBlocked) {
        pos = haystack.indexOf(query, pos + query.length);
        continue;
      }
      if (scanner) {
        while (scanner.getTextPos() <= pos) scanner.scan();
        const token = scanner.getToken();
        if (
          token !== ts.SyntaxKind.SingleLineCommentTrivia &&
          token !== ts.SyntaxKind.MultiLineCommentTrivia
        ) {
          pos = haystack.indexOf(query, pos + query.length);
          continue;
        }
      }
      if (pos > curLineEnd) {
        curLineStart = pos === 0 ? 0 : text.lastIndexOf("\n", pos - 1) + 1;
        while (countedUntil < curLineStart) {
          const nl = text.indexOf("\n", countedUntil);
          if (nl < 0 || nl >= curLineStart) break;
          lineNo++;
          countedUntil = nl + 1;
        }
        const rawEnd = text.indexOf("\n", pos);
        curLineEnd = rawEnd < 0 ? text.length : rawEnd;
        curLine = text.slice(curLineStart, curLineEnd);
      }
      const col = pos - curLineStart;
      rows.push(location(path, lineNo, col + 1, curLine, scanner ? "comment" : undefined));
      if (rows.length === 300) return true;
      if (!exact) {
        if (curLineEnd >= text.length) break;
        pos = haystack.indexOf(query, curLineEnd + 1);
        continue;
      }
      pos = haystack.indexOf(query, pos + query.length);
    }
    return false;
  }

  function search(
    input: Pick<typeof SearchRequest.Type, "query" | "changed">,
    mode: "text" | "identifier" | "supplemental" = "text",
  ) {
    if (!input.query || input.query.includes("\n")) return [];
    const exact = mode !== "text";
    const lowerQuery = input.query.toLowerCase();
    const query = exact ? input.query : lowerQuery;
    const queryIsAscii = !HAS_NON_ASCII.test(input.query);
    const regex = !exact && queryIsAscii ? new RegExp(escapeRegExp(input.query), "ig") : null;
    const dirCache = new Map<string, boolean>();
    const rows: CodeLocation[] = [];

    // Avoid building the full workspace index when only changed files are searched on a cold worker.
    if (input.changed && searchIndex === null) {
      for (const path of files) {
        if (!changed.has(path) || !searchable.test(path)) continue;
        const file = absolute(path);
        if (!lstatReadable(file, dirCache)) continue;
        const text = readDecodedFile(file);
        if (!text || text.includes("\0")) continue;
        if (searchInFile(path, text, !NON_ASCII_CWL.test(text), exact, query, regex, mode, rows)) {
          return rows;
        }
      }
      return rows;
    }

    const idx = ensureSearchIndex(dirCache);
    refreshBeforeSearch(idx, input.changed, dirCache);
    // Exact non-ASCII searches bypass the lowercased 4-gram index to preserve context-sensitive case forms (e.g. Greek Σ).
    const candidates = selectCandidates(idx, lowerQuery, input.changed, exact && !queryIsAscii);
    for (let ci = 0; ci < candidates.length; ci++) {
      const id = candidates[ci]!;
      const path = idx.paths[id]!;
      const text = loadAndIndexFile(idx, id, false, undefined, dirCache, false);
      if (!text) continue;
      if (searchInFile(path, text, idx.isAscii[id] === 1, exact, query, regex, mode, rows)) {
        return rows;
      }
    }
    return rows;
  }
  function findCandidateTsFiles(
    queries: readonly string[],
    rootPrefix: string,
    currentPath: string,
    maxFiles: number,
    moduleStem?: string,
  ): string[] {
    const uniqueQueries = [...new Set(queries.filter(Boolean))];
    if (uniqueQueries.length === 0 && !moduleStem) return [];
    const dirCache = new Map<string, boolean>();
    const idx = ensureSearchIndex(dirCache);
    refreshBeforeSearch(idx, false, dirCache);
    const candidateIds = new Set<number>();
    for (const query of uniqueQueries) {
      const ids = selectCandidates(idx, query.toLowerCase(), false, HAS_NON_ASCII.test(query));
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]!;
        if (supported.test(idx.paths[id]!) && idx.absolutes[id]!.startsWith(rootPrefix)) {
          candidateIds.add(id);
        }
      }
    }
    if (moduleStem) {
      const ids = selectCandidates(
        idx,
        moduleStem.toLowerCase(),
        false,
        HAS_NON_ASCII.test(moduleStem),
      );
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]!;
        if (supported.test(idx.paths[id]!) && idx.absolutes[id]!.startsWith(rootPrefix)) {
          candidateIds.add(id);
        }
      }
    }
    const parts = currentPath.split("/");
    const packagePrefix =
      (parts[0] === "packages" || parts[0] === "apps") && parts.length > 2
        ? `${parts[0]}/${parts[1]}/`
        : parts.length > 1
          ? `${parts[0]}/`
          : "";
    const priority = (id: number) => {
      const repoPath = idx.paths[id]!;
      if (changed.has(repoPath)) return 0;
      const inPackage = packagePrefix !== "" && repoPath.startsWith(packagePrefix);
      const isTest = isTestChangedFile(repoPath);
      if (inPackage && !isTest) return 1;
      if (!isTest) return 2;
      if (inPackage) return 3;
      return 4;
    };
    const ordered = [...candidateIds].sort((a, b) => priority(a) - priority(b) || a - b);
    const matched: string[] = [];
    for (let i = 0; i < ordered.length && matched.length < maxFiles; i++) {
      const id = ordered[i]!;
      const text = loadAndIndexFile(idx, id, false, undefined, dirCache, false);
      if (!text) continue;
      if (
        uniqueQueries.some((query) => hasExactIdentifier(text, query)) ||
        (moduleStem !== undefined && moduleStem !== "" && text.includes(moduleStem))
      ) {
        matched.push(idx.absolutes[id]!);
      }
    }
    return matched;
  }

  function inspect(input: typeof InspectRequest.Type): Inspection {
    const { path, line, column, operation } = input;
    const file = absolute(path);
    const text = read(file) ?? "";
    const lines = text.split("\n");
    const source = lines[line - 1] ?? "";
    const name =
      (source.slice(0, column - 1).match(/[\p{L}\d_$]+$/u)?.[0] ?? "") +
      (source.slice(column - 1).match(/^[\p{L}\d_$]+/u)?.[0] ?? "");
    const empty: Inspection = {
      engine: "Index",
      name,
      signature: "",
      documentation: "",
      definition: null,
      references: [],
      vision: [],
    };
    if (!allowed.has(path)) return empty;
    if (!supported.test(path)) {
      if (!name || operation === "vision") return empty;
      const imported = source.match(
        /(?:from\s+|import\s+|use\s+|(?:src|href)\s*=\s*)["']?([.\w:/-]+)/,
      )?.[1];
      const specifier = imported?.replaceAll("::", "/").replace(/^(?:crate|self)\//, "");
      if (operation !== "references" && specifier && specifier.split(/[./]/).includes(name)) {
        const target = specifier.includes("/") ? specifier : specifier.replaceAll(".", "/");
        const sibling = NodePath.posix.join(NodePath.posix.dirname(path), target);
        const module = files.find((candidate) => {
          const stem = candidate.replace(/\.[^./]+$/, "");
          return (
            candidate === sibling ||
            stem === sibling ||
            stem === target ||
            stem.endsWith("/" + target)
          );
        });
        if (module && module !== path)
          return {
            ...empty,
            signature: source.trim(),
            definition: location(module, 1, 1, ""),
          };
      }
      const hits = search({ query: name, changed: false }, "identifier");
      const related = path.replace(/\.[^./]+$/, "");
      const declarations = hits.filter((hit) => {
        if (hit.imported || hit.kind === "comment") return false;
        const token =
          hit.snippet.match(
            /(?:^|\s)(?:def|class|fn|func|type|struct|enum|const|let|var|function)\s+(?:\([^)]*\)\s+)?([\p{L}\d_$]+)/u,
          )?.[1] ??
          hit.snippet.match(/^\s*[."']?([\p{L}\d_$]+)["']?\s*(?:[:={]|\([^)]*\)\s*\{)/u)?.[1];
        return token === name;
      });
      const definition =
        declarations.find((hit) => hit.path.replace(/\.[^./]+$/, "") === related) ??
        declarations[0] ??
        null;
      return {
        ...empty,
        signature: definition?.snippet ?? source.trim(),
        definition,
        ...(definition ? { declarationPath: definition.path } : {}),
        references: hits.filter((hit) => hit !== definition),
      };
    }
    const result = { ...empty, engine: "TypeScript" as const };
    // Vision only supplies declaration positions for inline blame/usages buttons; parse just this
    // file's AST so opening a file never triggers a full TypeScript program build.
    if (operation === "vision") {
      if (!text) return result;
      const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const vision: Inspection["vision"][number][] = [];
      function visit(node: ts.Node) {
        if (vision.length >= 35) return;
        if (
          (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isClassDeclaration(node) ||
            ts.isInterfaceDeclaration(node) ||
            ts.isTypeAliasDeclaration(node) ||
            (ts.isVariableDeclaration(node) &&
              node.initializer &&
              (ts.isArrowFunction(node.initializer) ||
                ts.isFunctionExpression(node.initializer)))) &&
          node.name &&
          ts.isIdentifier(node.name)
        ) {
          const at = node.name.getStart(sourceFile);
          const loc = sourceFile.getLineAndCharacterOfPosition(at);
          vision.push({
            name: node.name.text,
            line: loc.line + 1,
            column: loc.character + 1,
            count: 0,
          });
        }
        ts.forEachChild(node, visit);
      }
      visit(sourceFile);
      return { ...result, vision };
    }
    const session = language(path);
    session.ensureFile(file);
    const { service } = session;
    const initialProgram = service.getProgram();
    const current = initialProgram?.getSourceFile(file);
    if (!current || !lines[line - 1] || column > source.length + 1) return empty;
    const position = current.getPositionOfLineAndCharacter(line - 1, column - 1);
    function locate(
      entry: ts.DocumentSpan,
      activeProgram: ts.Program | undefined,
      reference?: ts.ReferencedSymbolEntry,
    ): CodeLocation | null {
      const repoPath = relative(entry.fileName);
      const doc = activeProgram?.getSourceFile(entry.fileName);
      if (!doc || !allowed.has(repoPath)) return null;
      const at = doc.getLineAndCharacterOfPosition(entry.textSpan.start);
      const start = doc.getPositionOfLineAndCharacter(at.line, 0);
      const end = doc.text.indexOf("\n", start);
      return location(
        repoPath,
        at.line + 1,
        at.character + 1,
        doc.text.slice(start, end < 0 ? undefined : end),
        reference ? usageKind(nodeAt(doc, entry.textSpan.start), reference) : undefined,
      );
    }
    function references(at: number, declaration?: ts.DocumentSpan) {
      const rows = new Map<string, CodeLocation>();
      const groups = service.findReferences(file, at) ?? [];
      const activeProgram = service.getProgram();
      for (const group of groups) {
        for (const entry of group.references) {
          if (
            entry.fileName === declaration?.fileName &&
            entry.textSpan.start === declaration.textSpan.start
          )
            continue;
          const hit = locate(entry, activeProgram, entry);
          if (!hit || (entry.isDefinition && !hit.imported)) continue;
          rows.set(hit.path + ":" + hit.line + ":" + hit.column, hit);
        }
      }
      if (name) {
        for (const hit of search({ query: name, changed: false }, "supplemental"))
          rows.set(hit.path + ":" + hit.line + ":" + hit.column, hit);
      }
      const hits = [...rows.values()];
      hits.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column);
      return hits;
    }
    const span = service
      .getDefinitionAtPosition(file, position)
      ?.find((entry) => allowed.has(relative(entry.fileName)));
    const definition = span ? locate(span, initialProgram) : null;
    const doc = span && initialProgram?.getSourceFile(span.fileName);
    const definitionNode = span && doc ? nodeAt(doc, span.textSpan.start) : undefined;
    const symbolInfo =
      definitionNode && initialProgram
        ? describeSymbol(definitionNode, initialProgram.getTypeChecker())
        : {};
    const info = service.getQuickInfoAtPosition(file, position);
    const declaration =
      definition?.path === path &&
      definition.line === line &&
      column >= definition.column &&
      column < definition.column + name.length;
    const needsReferences =
      operation === "references" || (operation === "definition" && declaration);
    let referenceHits: CodeLocation[] = [];
    if (needsReferences) {
      const definitionName =
        definitionNode && ts.isIdentifier(definitionNode) ? definitionNode.text : "";
      const queries = definitionName && definitionName !== name ? [name, definitionName] : [name];
      const isDefault =
        hasDefaultExportModifier(definitionNode) || /\bexport\s+default\b/.test(source);
      const stem = isDefault ? moduleStemForPath(definition?.path ?? path) : undefined;
      session.prepareReferences(file, path, queries, stem);
      referenceHits = references(position, span).slice(0, 500);
    }
    return {
      ...result,
      definition,
      ...(definition ? { declarationPath: definition.path } : {}),
      ...symbolInfo,
      signature: ts.displayPartsToString(info?.displayParts).slice(0, 900),
      documentation: ts.displayPartsToString(info?.documentation).slice(0, 600),
      references: referenceHits,
    };
  }
  return {
    inspect,
    search,
    dispose: () => {
      if (releaseActiveSearchIndex === clearSearchIndex) releaseActiveSearchIndex = null;
      clearSearchIndex();
      for (const service of services.values()) service.dispose();
    },
  };
}

const projects = new Map<string, ReturnType<typeof project>>();
NodeWorkerThreads.parentPort?.on("message", ({ id, input, workspace }: NavigationMessage) => {
  try {
    if (workspace) {
      workspaces.set(input.snapshot, workspace);
      if (workspaces.size > 12) workspaces.delete(workspaces.keys().next().value!);
    }
    const current = workspaces.get(input.snapshot);
    if (!current) {
      NodeWorkerThreads.parentPort?.postMessage({ id, missing: true }, []);
      return;
    }
    let cached = projects.get(input.snapshot);
    if (!cached) {
      cached = project(current);
      projects.set(input.snapshot, cached);
      if (projects.size > 2) {
        const oldest = projects.keys().next().value!;
        projects.get(oldest)?.dispose();
        projects.delete(oldest);
      }
    }
    const value = "query" in input ? cached.search(input) : cached.inspect(input);
    NodeWorkerThreads.parentPort?.postMessage({ id, value }, []);
  } catch (error) {
    NodeWorkerThreads.parentPort?.postMessage(
      { id, error: error instanceof Error ? error.message : String(error) },
      [],
    );
  }
});
