/**
 * 本文件测试工作区 Git diff 的可见性与仓库 revision 加载策略。
 * 锁定 revision 刷新策略，以及整文件删除时的原始行号和删除标记。
 */

// @vitest-environment happy-dom

import { RepositoryProvider } from "@/modules/source-control/RepositoryContext";
import type { GitDiffResource } from "@/modules/source-control/gitTypes";
import type { RepositoryController } from "@/modules/source-control/useRepositoryController";
import { getChunks, getOriginalDoc } from "@codemirror/merge";
import { EditorView } from "@codemirror/view";
import type { ReactCodeMirrorProps } from "@uiw/react-codemirror";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gitDiffContent: vi.fn(),
  gitCommitFileDiff: vi.fn(),
  realEditor: false,
  diffViewMode: "split" as "split" | "inline",
}));

vi.mock("@/modules/ai/lib/native", () => ({
  native: {
    gitDiffContent: mocks.gitDiffContent,
    gitCommitFileDiff: mocks.gitCommitFileDiff,
  },
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: Object.assign(
    (
      select: (state: {
        diffViewMode: "split" | "inline";
        editorWordWrap: false;
      }) => unknown,
    ) => select({ diffViewMode: mocks.diffViewMode, editorWordWrap: false }),
    {
      getState: () => ({
        diffViewMode: "split",
        editorWordWrap: false,
        shortcuts: {},
      }),
    },
  ),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./lib/languageResolver", () => ({
  resolveLanguage: () => Promise.resolve(null),
  resolveLanguageSync: () => null,
}));
vi.mock("./lib/extensions", () => ({
  buildSharedExtensions: () => [],
  DEFAULT_INDENT: [],
  FOCUSABLE_READONLY_EXTENSIONS: [],
  languageCompartment: { of: () => [] },
  READONLY_EXTENSIONS: [],
  reconfigureWordWrap: vi.fn(),
  wrapCompartment: { of: () => [], reconfigure: () => [] },
}));
vi.mock("./lib/useEditorThemeExt", () => ({ useEditorThemeExt: () => [] }));
vi.mock("@uiw/react-codemirror", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@uiw/react-codemirror")>();
  const { default: CodeMirror } = actual;
  return {
    ...actual,
    default: (props: ReactCodeMirrorProps) =>
      mocks.realEditor ? (
        <CodeMirror {...props} />
      ) : (
        <div data-testid="inline-diff" data-value={props.value}>
          {props.value}
        </div>
      ),
  };
});
vi.mock("./SplitDiffView", async (importOriginal) => {
  const { SplitDiffView } =
    await importOriginal<typeof import("./SplitDiffView")>();
  return {
    SplitDiffView: (props: ComponentProps<typeof SplitDiffView>) =>
      mocks.realEditor ? (
        <SplitDiffView {...props} />
      ) : (
        <div
          data-testid="split-diff"
          data-original={props.original}
          data-word-wrap={props.wordWrap}
        >
          {props.modified}
        </div>
      ),
  };
});

import { CommitGitDiffPane, WorkingGitDiffPane } from "./GitDiffPane";
import { ReadonlyDiff } from "./ReadonlyDiff";

const source = {
  repoRoot: "C:/work",
  path: "src/main.ts",
  side: "worktree" as const,
  originalPath: null,
};

function repositoryController(revision: number): RepositoryController {
  return {
    repo: {
      repoRoot: source.repoRoot,
      branch: "main",
      upstream: null,
      isDetached: false,
    },
    status: null,
    changedCount: 0,
    upstream: null,
    ahead: 0,
    behind: 0,
    hasRepo: true,
    isLoading: false,
    localError: null,
    busyAction: null,
    lastRemoteError: null,
    remoteOperation: null,
    cancelRemoteAction: vi.fn(),
    revision,
    graphRevision: null,
    diffStats: null,
    refresh: vi.fn(),
    runRemoteAction: vi.fn(),
  };
}

function diffResult(version: string) {
  return {
    originalContent: `before ${version}`,
    modifiedContent: `after ${version}`,
    isBinary: false,
    fallbackPatch: "",
    truncated: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let root: Root | null = null;

function renderPane(
  revision: number,
  active: boolean,
  diffSource: GitDiffResource = source,
) {
  root?.render(
    <RepositoryProvider controller={repositoryController(revision)}>
      <WorkingGitDiffPane source={diffSource} active={active} />
    </RepositoryProvider>,
  );
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.clearAllMocks();
  mocks.gitDiffContent.mockReset();
  mocks.gitCommitFileDiff.mockReset();
  mocks.realEditor = false;
  mocks.diffViewMode = "split";
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("WorkingGitDiffPane", () => {
  it("deduplicates the same revision and preserves the mounted diff during refresh", async () => {
    mocks.gitDiffContent.mockResolvedValueOnce(diffResult("one"));
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => renderPane(1, true));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("after one"),
    );
    const mountedDiff = container.querySelector('[data-testid="split-diff"]');

    await act(async () => renderPane(1, true));
    expect(mocks.gitDiffContent).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="split-diff"]')).toBe(
      mountedDiff,
    );

    const refresh = deferred<ReturnType<typeof diffResult>>();
    mocks.gitDiffContent.mockReturnValueOnce(refresh.promise);
    await act(async () => renderPane(2, true));
    await vi.waitFor(() =>
      expect(mocks.gitDiffContent).toHaveBeenCalledTimes(2),
    );
    expect(container.textContent).toContain("after one");
    expect(container.textContent).not.toContain("diff.loading");
    expect(container.querySelector('[data-testid="split-diff"]')).toBe(
      mountedDiff,
    );

    await act(async () => refresh.resolve(diffResult("two")));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("after two"),
    );
    expect(container.querySelector('[data-testid="split-diff"]')).toBe(
      mountedDiff,
    );

    mocks.gitDiffContent.mockRejectedValueOnce(new Error("refresh failed"));
    await act(async () => renderPane(3, true));
    await vi.waitFor(() =>
      expect(mocks.gitDiffContent).toHaveBeenCalledTimes(3),
    );
    expect(container.textContent).toContain("after two");
    expect(container.querySelector('[data-testid="split-diff"]')).toBe(
      mountedDiff,
    );
  });

  it("defers a hidden revision until the diff becomes visible", async () => {
    mocks.gitDiffContent.mockResolvedValue(diffResult("current"));
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => renderPane(1, true));
    await vi.waitFor(() =>
      expect(mocks.gitDiffContent).toHaveBeenCalledTimes(1),
    );
    await act(async () => renderPane(2, false));
    expect(mocks.gitDiffContent).toHaveBeenCalledTimes(1);

    await act(async () => renderPane(2, true));
    await vi.waitFor(() =>
      expect(mocks.gitDiffContent).toHaveBeenCalledTimes(2),
    );
  });

  it("uses the inline view when either side of a text diff is empty", async () => {
    mocks.gitDiffContent
      .mockResolvedValueOnce({
        ...diffResult("added"),
        originalContent: "",
      })
      .mockResolvedValueOnce({
        ...diffResult("deleted"),
        modifiedContent: "",
      });
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => renderPane(1, true));
    await vi.waitFor(() =>
      expect(
        container
          .querySelector('[data-testid="inline-diff"]')
          ?.getAttribute("data-value"),
      ).toBe("after added"),
    );
    expect(container.querySelector('[data-testid="split-diff"]')).toBeNull();

    await act(async () => renderPane(2, true));
    await vi.waitFor(() =>
      expect(
        container
          .querySelector('[data-testid="inline-diff"]')
          ?.getAttribute("data-value"),
      ).toBe("before deleted"),
    );
    expect(container.querySelector('[data-testid="split-diff"]')).toBeNull();
  });

  it("temporarily toggles word wrap for the current diff", async () => {
    mocks.gitDiffContent.mockResolvedValue(diffResult("current"));
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => renderPane(1, true));
    await vi.waitFor(() =>
      expect(
        container.querySelector('[data-testid="split-diff"]'),
      ).not.toBeNull(),
    );

    const diff = container.querySelector('[data-testid="split-diff"]');
    expect(diff?.getAttribute("data-word-wrap")).toBe("false");
    await act(async () => {
      diff?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          code: "KeyZ",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(diff?.getAttribute("data-word-wrap")).toBe("true");
  });

  it("highlights large Git patches and reveals only nearby unchanged lines", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mocks.realEditor = true;
    const originalLines = Array.from(
      { length: 9030 },
      (_, index) => `line ${index + 1} 未改动的上下文内容`,
    );
    originalLines[8031] = "context";
    originalLines[8032] = "old value";
    originalLines[8999] = "old status";
    originalLines[9000] = "trailing context";
    const modifiedLines = [...originalLines];
    modifiedLines.splice(8032, 1, "new value", "another value");
    modifiedLines[9000] = "new status";
    const patch = [
      "diff --git a/large.mjs b/large.mjs",
      "--- a/large.mjs",
      "+++ b/large.mjs",
      "@@ -8032,2 +8032,3 @@",
      " context",
      "-old value",
      "+new value",
      "+another value",
      "@@ -9000,2 +9001,2 @@",
      "-old status",
      "+new status",
      " trailing context",
      "",
    ].join("\n");
    const result = {
      ...diffResult("large"),
      originalContent: originalLines.join("\n"),
      modifiedContent: modifiedLines.join("\n"),
      fallbackPatch: patch,
    };
    mocks.gitDiffContent.mockResolvedValueOnce(result).mockResolvedValueOnce({
      ...result,
      fallbackPatch: patch.replace(/8032/g, "8042"),
    });
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const readGutter = (side: "oldLine" | "newLine") =>
      [
        ...container.querySelectorAll<HTMLElement>(
          `.cm-gitPatch-${side} .cm-gutterElement`,
        ),
      ]
        .filter((element) => element.style.visibility !== "hidden")
        .map((element) => element.textContent);

    await act(async () =>
      renderPane(1, true, { ...source, path: "large.mjs" }),
    );
    expect(container.querySelector(".cm-mergeView")).toBeNull();
    const editor = container.querySelector<HTMLElement>(".cm-editor");
    if (!editor) throw new Error("missing patch editor");
    const view = EditorView.findFromDOM(editor);
    if (!view) throw new Error("missing patch editor view");
    const buttons = () =>
      container.querySelectorAll<HTMLButtonElement>(".cm-gitPatchExpand");
    expect(buttons()).toHaveLength(3);
    expect(view.state.doc.lines).toBe(10);
    expect(readGutter("oldLine")).toEqual(["8032", "8033", "9000", "9001"]);
    expect(readGutter("newLine")).toEqual([
      "8032",
      "8033",
      "8034",
      "9001",
      "9002",
    ]);
    expect(container.querySelectorAll(".cm-gitPatchRemoved")).toHaveLength(2);
    expect(container.querySelectorAll(".cm-changedLine")).toHaveLength(3);
    expect(
      container.querySelectorAll(".cm-deletedText").item(1)?.textContent,
    ).toBe("old");
    expect(
      container.querySelectorAll(".cm-changedText").item(2)?.textContent,
    ).toBe("new");

    const selectedText = "trailing context";
    const selectionStart = view.state.doc.toString().indexOf(selectedText);
    Object.defineProperties(view.scrollDOM, {
      scrollHeight: { value: 600, configurable: true },
      clientHeight: { value: 200, configurable: true },
    });
    await act(async () => {
      view.dispatch({
        selection: {
          anchor: selectionStart,
          head: selectionStart + selectedText.length,
        },
      });
    });
    await act(async () => buttons()[1].click());
    const patchRail =
      view.dom.querySelector<HTMLDivElement>(".cm-changeOverview");
    expect(patchRail?.hidden).toBe(false);
    expect(
      patchRail?.querySelector(".cm-changeOverview-deleted"),
    ).not.toBeNull();
    expect(patchRail?.querySelector(".cm-changeOverview-added")).not.toBeNull();
    expect(view.state.doc.lines).toBe(20);
    expect(view.state.doc.toString()).toContain(originalLines[8033]);
    expect(view.state.doc.toString()).toContain(originalLines[8998]);
    expect(readGutter("oldLine")).toContain("8034");
    expect(readGutter("newLine")).toContain("8035");
    expect(
      view.state.sliceDoc(
        view.state.selection.main.from,
        view.state.selection.main.to,
      ),
    ).toBe(selectedText);
    await act(async () => buttons()[0].click());
    expect(view.state.doc.lines).toBe(30);
    expect(view.state.doc.toString()).toContain(originalLines[8030]);
    await act(async () => buttons()[2].click());
    expect(view.state.doc.lines).toBe(40);
    expect(view.state.doc.toString()).toContain(originalLines[9001]);
    expect(mocks.gitDiffContent).toHaveBeenCalledTimes(1);

    await act(async () =>
      renderPane(2, true, { ...source, path: "large.mjs" }),
    );
    expect(view.state.doc.lines).toBe(10);
    expect(readGutter("oldLine")).toEqual(["8042", "8043", "9000", "9001"]);
    expect(readGutter("newLine")).toEqual([
      "8042",
      "8043",
      "8044",
      "9001",
      "9002",
    ]);
  });

  it.each([
    ["binary", "@@ -10 +10 @@\n-before\n+after\n"],
    ["truncated", "@@ -10 +10 @@\n-before\n+after\n"],
    ["malformed", "@@ -10,2 +10,2 @@\n-before\n+after\n"],
  ])(
    "preserves the raw fallback for a %s patch",
    async (kind, fallbackPatch) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      mocks.gitDiffContent.mockResolvedValueOnce({
        ...diffResult("fallback"),
        isBinary: kind === "binary",
        truncated: kind === "truncated",
        fallbackPatch,
      });
      const container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);

      await act(async () => renderPane(1, true));
      expect(
        container.querySelector('[data-testid="inline-diff"]')?.textContent,
      ).toBe(fallbackPatch);
    },
  );

  it.each(["split", "inline"] as const)(
    "renders whole-file additions and deletions cleanly without full-page diff highlights in %s mode",
    async (mode) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      mocks.realEditor = true;
      mocks.diffViewMode = mode;
      const original = "first\n\nthird\n";
      mocks.gitDiffContent.mockResolvedValue({
        ...diffResult("deleted"),
        originalContent: original,
        modifiedContent: "",
      });
      const container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);

      await act(async () => renderPane(1, true));
      await vi.waitFor(() => {
        const editor = container.querySelector<HTMLElement>(".cm-editor");
        if (!editor) throw new Error("missing editor");
        expect(EditorView.findFromDOM(editor)?.state.doc.toString()).toBe(
          original,
        );
      });
      const editor = container.querySelector<HTMLElement>(".cm-editor");
      expect(
        [
          ...container.querySelectorAll<HTMLElement>(
            ".cm-lineNumbers .cm-gutterElement",
          ),
        ]
          .filter((element) => element.style.visibility !== "hidden")
          .map((element) => element.textContent),
      ).toEqual(["1", "2", "3", "4"]);
      expect(container.querySelectorAll(".cm-changedLine")).toHaveLength(0);
      expect(container.querySelector(".cm-changeGutter")).toBeNull();
      expect(container.querySelectorAll(".cm-changedText")).toHaveLength(0);
      expect(container.querySelector('[data-testid="split-diff"]')).toBeNull();

      if (!editor) throw new Error("missing editor");
      const view = EditorView.findFromDOM(editor);
      if (!view) throw new Error("missing editor view");
      Object.defineProperties(view.scrollDOM, {
        scrollHeight: { value: 200 },
        clientHeight: { value: 100 },
      });
      mocks.gitDiffContent.mockResolvedValue({
        ...diffResult("deleted"),
        originalContent: "updated\ncontent",
        modifiedContent: "",
      });
      await act(async () => renderPane(2, true));
      await vi.waitFor(() =>
        expect(view.state.doc.toString()).toBe("updated\ncontent"),
      );
      expect(container.querySelector(".cm-editor")).toBe(editor);
      expect(container.querySelector(".cm-changeGutter")).toBeNull();
      expect(container.querySelectorAll(".cm-changedLine")).toHaveLength(0);
      expect(
        container.querySelector(".cm-changeOverview-deleted"),
      ).not.toBeNull();
      expect(container.querySelector(".cm-changeOverview-added")).toBeNull();

      mocks.gitDiffContent.mockResolvedValue({
        ...diffResult("restored"),
        originalContent: "",
        modifiedContent: "restored\nfile",
      });
      await act(async () => renderPane(3, true));
      await vi.waitFor(() =>
        expect(view.state.doc.toString()).toBe("restored\nfile"),
      );
      expect(container.querySelectorAll(".cm-changedLine")).toHaveLength(0);
      expect(container.querySelectorAll(".cm-changedText")).toHaveLength(0);
      expect(container.querySelectorAll(".cm-changeOverview")).toHaveLength(1);
      expect(container.querySelector(".cm-changeOverview-deleted")).toBeNull();
      expect(
        container.querySelector(".cm-changeOverview-added"),
      ).not.toBeNull();
    },
  );
});

it.each(["split", "inline"] as const)(
  "%s Git diff 在提交、暂存和工作区刷新后只标记分散的修改行",
  async (mode) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mocks.realEditor = true;
    mocks.diffViewMode = mode;
    const base = Array.from(
      { length: 600 },
      (_, index) =>
        `const option${index} = "keep the existing configuration ${index}";`,
    );
    const stagedLines = [5, 105, 205, 305, 405, 505, 595];
    const worktreeLines = [12, 112, 212, 312, 412, 512, 592];
    const staged = base.map((line, index) =>
      stagedLines.includes(index + 1) ? line.replace("keep", "stage") : line,
    );
    const worktree = staged.map((line, index) =>
      worktreeLines.includes(index + 1) ? line.replace("keep", "edit") : line,
    );
    const committed = {
      ...diffResult("history"),
      originalContent: base.join("\n"),
      modifiedContent: staged.join("\n"),
    };
    const worktreeDiff = () => ({
      ...committed,
      originalContent: staged.join("\n"),
      modifiedContent: worktree.join("\n"),
    });
    const container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);

    const checkChanges = async (
      result: typeof committed,
      changedLines: number[],
    ) => {
      const editor = container.querySelector<HTMLElement>(".cm-merge-b");
      const view = editor && EditorView.findFromDOM(editor);
      if (!view) throw new Error("missing Git diff editor");
      await vi.waitFor(() => {
        const { state } = view;
        const left = container.querySelector<HTMLElement>(".cm-merge-a");
        const originalDoc = left
          ? EditorView.findFromDOM(left)?.state.doc
          : getOriginalDoc(state);
        expect(originalDoc?.toString()).toBe(result.originalContent);
        expect(state.doc.toString()).toBe(result.modifiedContent);
        expect(
          getChunks(state)?.chunks.map((chunk) => [
            state.doc.lineAt(chunk.fromB).number,
            state.doc.lineAt(chunk.endB).number,
          ]),
        ).toEqual(changedLines.map((line) => [line, line]));
      });
      return editor;
    };

    mocks.gitCommitFileDiff.mockResolvedValueOnce(committed);
    await act(async () => {
      root?.render(<CommitGitDiffPane source={{ ...source, sha: "sparse" }} />);
    });
    await checkChanges(committed, stagedLines);

    mocks.gitDiffContent.mockResolvedValueOnce(committed);
    await act(async () => renderPane(1, true, { ...source, side: "index" }));
    await checkChanges(committed, stagedLines);

    const initial = worktreeDiff();
    mocks.gitDiffContent.mockResolvedValueOnce(initial);
    await act(async () => renderPane(1, true));
    const editor = await checkChanges(initial, worktreeLines);

    staged[11] = worktree[11];
    const afterStaging = worktreeDiff();
    mocks.gitDiffContent.mockResolvedValueOnce(afterStaging);
    await act(async () => renderPane(2, true));
    const remaining = worktreeLines.slice(1);
    expect(await checkChanges(afterStaging, remaining)).toBe(editor);

    worktree[19] = worktree[19].replace("keep", "edit");
    const afterEditing = worktreeDiff();
    mocks.gitDiffContent.mockResolvedValueOnce(afterEditing);
    await act(async () => renderPane(3, true));
    expect(await checkChanges(afterEditing, [20, ...remaining])).toBe(editor);
  },
);

it.each(["commit", "readonly"] as const)(
  "%s 统一 Diff 的删除内容显示原始行号",
  async (kind) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mocks.realEditor = true;
    mocks.diffViewMode = "inline";
    const originalContent = "old first\nold second\nold third";
    const modifiedContent = "replacement";
    const result = {
      ...diffResult("history"),
      originalContent,
      modifiedContent,
    };
    mocks.gitDiffContent.mockResolvedValue(result);
    mocks.gitCommitFileDiff.mockResolvedValue(result);
    const container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () => {
      root?.render(
        kind === "commit" ? (
          <CommitGitDiffPane
            source={{
              repoRoot: source.repoRoot,
              sha: "commit",
              path: source.path,
              originalPath: null,
            }}
          />
        ) : (
          <ReadonlyDiff
            path={source.path}
            before={originalContent}
            after={modifiedContent}
          />
        ),
      );
    });
    await vi.waitFor(() =>
      expect(container.querySelectorAll(".cm-deletedLineNumber")).toHaveLength(
        3,
      ),
    );
    expect(
      [...container.querySelectorAll(".cm-deletedLineNumber")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["1", "2", "3"]);
    expect(container.querySelector(".cm-changeGutter")).toBeNull();
    const editor = container.querySelector<HTMLElement>(".cm-editor");
    expect(editor && EditorView.findFromDOM(editor)?.state.doc.toString()).toBe(
      modifiedContent,
    );
  },
);

it("AI ReadonlyDiff 对长文件分散改动与整文件增删均渲染行优先概览", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.realEditor = true;
  const originalLines = Array.from(
    { length: 400 },
    (_, i) => `const entry${i} = "unchanged ${i}";`,
  );
  const modifiedLines = [...originalLines];
  modifiedLines[10] = 'const entry10 = "updated 10";';
  modifiedLines[380] = 'const entry380 = "updated 380";';

  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);

  await act(async () => {
    root?.render(
      <ReadonlyDiff
        path="src/large.ts"
        before={originalLines.join("\n")}
        after={modifiedLines.join("\n")}
        focusable
      />,
    );
  });

  const readonlyEditor = container.querySelector<HTMLElement>(".cm-editor");
  const readonlyView = readonlyEditor && EditorView.findFromDOM(readonlyEditor);
  if (!readonlyView) throw new Error("missing ReadonlyDiff view");
  expect(getChunks(readonlyView.state)?.chunks).toHaveLength(2);

  Object.defineProperties(readonlyView.scrollDOM, {
    scrollHeight: { value: 600, configurable: true },
    clientHeight: { value: 200, configurable: true },
  });
  await act(async () => {
    readonlyView.dispatch({ selection: { anchor: 0 } });
  });
  const readonlyRail =
    readonlyView.dom.querySelector<HTMLDivElement>(".cm-changeOverview");
  expect(readonlyRail?.hidden).toBe(false);
  expect(
    readonlyRail?.querySelectorAll(".cm-changeOverview-deleted"),
  ).toHaveLength(2);
  expect(
    readonlyRail?.querySelectorAll(".cm-changeOverview-added"),
  ).toHaveLength(2);

  // 整文件新增时渲染纯绿概览且正文不包裹 diff 行色块。
  await act(async () => {
    root?.render(
      <ReadonlyDiff
        path="src/new.ts"
        before=""
        after={"first\nsecond"}
        focusable
      />,
    );
  });
  const addedEditor = container.querySelector<HTMLElement>(".cm-editor");
  const addedView = addedEditor && EditorView.findFromDOM(addedEditor);
  if (!addedView) throw new Error("missing added ReadonlyDiff view");
  Object.defineProperties(addedView.scrollDOM, {
    scrollHeight: { value: 600, configurable: true },
    clientHeight: { value: 200, configurable: true },
  });
  await act(async () => {
    addedView.dispatch({ effects: EditorView.scrollIntoView(0) });
  });
  const addedRail =
    addedView.dom.querySelector<HTMLDivElement>(".cm-changeOverview");
  expect(addedRail?.hidden).toBe(false);
  expect(addedRail?.querySelector(".cm-changeOverview-added")).not.toBeNull();
  expect(addedRail?.querySelector(".cm-changeOverview-deleted")).toBeNull();
  expect(container.querySelectorAll(".cm-changedLine")).toHaveLength(0);
});
