// @vitest-environment happy-dom

/**
 * 本文件测试标签栏控件的结构约束和文件路径菜单的复制行为。
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Tab } from "@/modules/workbench/types";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabBar } from "./TabBar";

const copy = vi.hoisted(() => vi.fn());
const resolveFile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clipboard", () => ({ writeClipboardText: copy }));
vi.mock("@/modules/file-actions/actions", () => ({
  resolveFileReference: resolveFile,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, "TabBar.tsx"), "utf8");

describe("TabBar close control", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("reserves trailing space whenever the tab can close", () => {
    expect(source).toMatch(/canClose\s+\? "ps-1\.5! pe-7!"/);
    expect(source).toMatch(/canClose\s+\? "ps-2! pe-7!"/);
  });

  it("keeps close pointer events out of tab selection and drag handling", () => {
    expect(source).toContain("event.stopPropagation();");
    expect(source).toContain(
      "onPointerUp={(event) => event.stopPropagation()}",
    );
    expect(source).toContain("onClose(t.id);");
  });

  it.each([true, false])(
    "keeps the active tab close button visible while hiding inactive ones by default (activeGroup=%s)",
    async (activeGroup) => {
      const tabs: Tab[] = [
        { kind: "terminal", id: 1, spaceId: "default", title: "Active" },
        { kind: "terminal", id: 2, spaceId: "default", title: "Inactive" },
      ];
      await renderTabBar(root, { tabs, activeId: 1, activeGroup });

      const activeClose = container.querySelector<HTMLButtonElement>(
        '[data-tab-id="1"] button[aria-label="closeTab"]',
      );
      const inactiveClose = container.querySelector<HTMLButtonElement>(
        '[data-tab-id="2"] button[aria-label="closeTab"]',
      );
      expect(activeClose).not.toBeNull();
      expect(inactiveClose).not.toBeNull();

      // 激活页无论分屏组是否聚焦都常驻可见，并通过次要色与悬停态区分层次。
      expect(activeClose?.className).toContain("opacity-100");
      expect(activeClose?.className).not.toContain("opacity-0");
      expect(activeClose?.className).toContain("text-muted-foreground");
      expect(activeClose?.className).toContain("hover:bg-interactive-active");
      expect(activeClose?.className).toContain("hover:text-foreground");
      expect(activeClose?.className).not.toContain("opacity-60");
      expect(activeClose?.className).not.toContain("hover:bg-accent");

      // 非激活页默认隐藏，悬停标签或键盘聚焦时显示。
      expect(inactiveClose?.className).toContain("opacity-0");
      expect(inactiveClose?.className).toContain("group-hover:opacity-100");
      expect(inactiveClose?.className).toContain("focus-visible:opacity-100");
      expect(inactiveClose?.className).toContain("hover:bg-interactive-active");
      expect(inactiveClose?.className).toContain("hover:text-foreground");
    },
  );
});

const noop = () => {};

function renderTabBar(
  root: ReturnType<typeof createRoot>,
  props: {
    tabs: Tab[];
    activeId?: number;
    activeGroup?: boolean;
    onSelect?: (id: number) => void;
    onOpenDiffFile?: (
      path: string,
      repoRoot: string,
      groupId: number,
      tabId: number,
    ) => void;
  },
) {
  return act(async () =>
    root.render(
      createElement(TabBar, {
        groupId: 1,
        tabs: props.tabs,
        activeId: props.activeId ?? 1,
        activeGroup: props.activeGroup ?? true,
        canClose: true,
        onSelect: props.onSelect ?? noop,
        onNew: noop,
        onNewBlock: noop,
        onNewPrivate: noop,
        onNewWebPreview: noop,
        onNewEditor: noop,
        onClose: noop,
        onOpenDiffFile: props.onOpenDiffFile ?? noop,
        onRunPythonFile: noop,
        onAttachFileToAgent: noop,
        onPin: noop,
        onRename: noop,
        onDropTab: noop,
        onSplitTab: noop,
      }),
    ),
  );
}

describe("TabBar interaction colors", () => {
  it("uses shared active and hover semantics without mode overrides", () => {
    expect(source).toContain("bg-background shadow-xs");
    expect(source).toContain("after:bg-primary");
    expect(source).toContain('"text-muted-foreground hover:text-foreground"');
    expect(source).not.toContain("hover:text-foreground/80");
  });
});

describe("TabBar editor icon", () => {
  it("keeps the file icon passive and does not restore language overrides", () => {
    expect(source).toContain("<TabIcon tab={t} />");
    expect(source).not.toContain("onOverrideLanguage");
    expect(source).not.toContain("showAllLanguages");
  });
});

describe("TabBar file actions", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const openDiffFile = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    copy.mockClear();
    resolveFile.mockReset();
    openDiffFile.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function openMenu() {
    await act(async () => {
      container
        .querySelector('[role="tab"]')
        ?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, button: 2 }),
        );
    });
  }

  async function renderTabMenu(tab: Tab) {
    await renderTabBar(root, { tabs: [tab], onOpenDiffFile: openDiffFile });
    await openMenu();
  }

  function menuItem(label: string) {
    return Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === label);
  }

  it("offers only the requested Explorer actions for file tabs", () => {
    expect(source).toContain('tr("common:fileActions.reveal")');
    expect(source).toContain('tr("explorer:menu.copyPath")');
    expect(source).toContain('tr("explorer:menu.copyRelativePath")');
    expect(source).toContain('tr("explorer:menu.attachToAgent")');
    expect(source).toContain("{filePath && (");
  });

  it.each([
    ["editor", "/repo/other", "/repo", "/repo/src/file.ts", "src/file.ts"],
    ["markdown", "/repo/docs", "/repo", "/repo/docs/file.md", "docs/file.md"],
    ["editor", "/repo", undefined, "/repo/src/file.ts", "src/file.ts"],
    ["editor", "/repo/other", undefined, "/repo/src/file.ts", undefined],
  ] as const)(
    "%s 文件标签的文件树根为 %s、复制基准为 %s 时复制相对路径",
    async (kind, explorerRoot, copyPathRoot, filePath, relativePath) => {
      await renderTabMenu({
        kind,
        id: 1,
        spaceId: "default",
        title: "file",
        path: filePath,
        explorerRoot,
        copyPathRoot,
        dirty: false,
        preview: true,
      });
      const item = menuItem("explorer:menu.copyRelativePath");
      expect(item).toBeDefined();
      await act(async () => item?.click());
      if (relativePath) {
        expect(copy).toHaveBeenCalledExactlyOnceWith(relativePath);
      } else {
        expect(item?.getAttribute("aria-disabled")).toBe("true");
        expect(copy).not.toHaveBeenCalled();
      }
    },
  );

  const diffTab = {
    id: 1,
    spaceId: "default",
    title: "file.ts",
    path: "src/file.ts",
    repoRoot: "/repo",
    originalPath: "src/old.ts",
    preview: true,
  };

  const historyTab = {
    ...diffTab,
    kind: "git-commit-file",
    sha: "0123456789abcdef",
    shortSha: "0123456",
    subject: "Rename file",
  } as const;

  it.each([
    [
      "worktree",
      { ...diffTab, kind: "git-diff", side: "worktree" },
      "menu.openFile",
    ],
    ["index", { ...diffTab, kind: "git-diff", side: "index" }, "menu.openFile"],
    ["history", historyTab, "menu.openWorkingFile"],
  ] as const)(
    "opens the current file from a %s diff",
    async (source, tab, label) => {
      resolveFile.mockResolvedValue({
        path: "/repo/src/file.ts",
        isDir: false,
      });
      await renderTabMenu(tab);
      expect(menuItem("common:fileActions.reveal")).toBeDefined();
      expect(Boolean(menuItem("gitHistory:copySha"))).toBe(
        source === "history",
      );
      await act(async () => menuItem(label)?.click());
      expect(openDiffFile).toHaveBeenCalledExactlyOnceWith(
        "/repo/src/file.ts",
        "/repo",
        1,
        1,
      );
    },
  );

  it("copies paths and the full SHA even when the historical file is missing", async () => {
    resolveFile.mockRejectedValue(new Error("missing file"));
    await renderTabMenu(historyTab);
    expect(menuItem("menu.openWorkingFile")).toBeUndefined();
    expect(menuItem("common:fileActions.reveal")).toBeUndefined();
    await act(async () => menuItem("menu.copyAbsolutePath")?.click());
    await openMenu();
    await act(async () => menuItem("menu.copyRelativePath")?.click());
    await openMenu();
    await act(async () => menuItem("gitHistory:copySha")?.click());
    expect(copy.mock.calls).toEqual([
      ["/repo/src/file.ts"],
      ["src/file.ts"],
      ["0123456789abcdef"],
    ]);
  });
});

describe("TabBar overflow layout and reveal", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("keeps the new-tab button outside the scroll viewport, fades overflow edges, and reveals clipped tabs on switch or re-click", async () => {
    const tabs: Tab[] = [1, 2, 3].map((id) => ({
      kind: "terminal",
      id,
      spaceId: "default",
      title: `Tab ${id}`,
      private: false,
    }));
    await renderTabBar(root, { tabs, activeId: 1 });

    const bar = container.querySelector<HTMLElement>(
      '[data-workbench-tabbar="1"]',
    );
    const scroll = container.querySelector<HTMLElement>(
      '[data-workbench-tab-scroll="1"]',
    );
    const newTabButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="newTab"]',
    );
    expect(bar).not.toBeNull();
    expect(scroll).not.toBeNull();
    expect(newTabButton).not.toBeNull();
    expect(scroll?.contains(newTabButton as Node)).toBe(false);
    expect(bar?.contains(newTabButton as Node)).toBe(true);
    expect(newTabButton?.className).not.toContain("sticky");
    expect(newTabButton?.className).not.toContain("bg-card");
    expect(scroll?.style.maskImage).toBeFalsy();

    Object.defineProperty(scroll, "clientWidth", {
      value: 200,
      configurable: true,
    });
    Object.defineProperty(scroll, "scrollWidth", {
      value: 420,
      configurable: true,
    });
    Object.defineProperty(scroll, "clientLeft", {
      value: 0,
      configurable: true,
    });
    vi.spyOn(scroll as HTMLElement, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 200, 28),
    );
    vi.spyOn(scroll as HTMLElement, "scrollTo").mockImplementation(
      (options?: ScrollToOptions | number) => {
        if (!scroll) return;
        if (typeof options === "number") scroll.scrollLeft = options;
        else if (typeof options?.left === "number")
          scroll.scrollLeft = options.left;
      },
    );

    const tab3Cell = scroll?.querySelector<HTMLElement>('[data-tab-id="3"]');
    expect(tab3Cell).not.toBeNull();
    const tab3Rect = vi.spyOn(tab3Cell as HTMLElement, "getBoundingClientRect");
    tab3Rect.mockReturnValue(new DOMRect(160, 0, 90, 28));

    await renderTabBar(root, { tabs, activeId: 3 });
    expect(scroll?.style.maskImage).toContain("linear-gradient(to right");
    expect(scroll?.scrollLeft).toBe(70);

    // 当前已激活标签被滚出一半后再次点击，仍需滚回完整可见。
    if (scroll) scroll.scrollLeft = 20;
    tab3Rect.mockReturnValue(new DOMRect(175, 0, 90, 28));
    const tab3Trigger = tab3Cell?.querySelector<HTMLElement>('[role="tab"]');
    await act(async () => {
      tab3Trigger?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 185,
          clientY: 14,
        }),
      );
      tab3Trigger?.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 185,
          clientY: 14,
        }),
      );
    });
    expect(scroll?.scrollLeft).toBe(105);

    // 激活背景滑块必须被裁剪在标签列表边界内，防止关闭标签收缩时过渡滑块撑大 scrollWidth 残留右侧渐隐。
    const pillTrack = scroll?.querySelector<HTMLElement>(
      "[data-tab-pill-track]",
    );
    expect(pillTrack).not.toBeNull();
    expect(pillTrack?.className).toContain("inset-0");
    expect(pillTrack?.className).toContain("overflow-hidden");
    expect(pillTrack?.firstElementChild?.tagName).toBe("SPAN");

    // 连续关闭到只剩单个未溢出标签时，边缘渐隐遮罩必须清空。
    Object.defineProperty(scroll, "clientWidth", {
      value: 100,
      configurable: true,
    });
    Object.defineProperty(scroll, "scrollWidth", {
      value: 100,
      configurable: true,
    });
    if (scroll) scroll.scrollLeft = 0;
    await renderTabBar(root, { tabs: [tabs[0]], activeId: 1 });
    expect(scroll?.style.maskImage).toBeFalsy();
  });

  it("reserves italic overhang room for preview tab titles without widening normal tabs", async () => {
    const tabs: Tab[] = [
      {
        kind: "editor",
        id: 1,
        spaceId: "default",
        title: "docker-compose.yml",
        path: "/repo/docker-compose.yml",
        dirty: false,
        preview: true,
      },
      {
        kind: "editor",
        id: 2,
        spaceId: "default",
        title: "package.json",
        path: "/repo/package.json",
        dirty: false,
        preview: false,
      },
    ];
    await renderTabBar(root, { tabs, activeId: 1 });

    const previewLabel = container.querySelector<HTMLElement>(
      '[data-tab-id="1"] span.truncate',
    );
    const pinnedLabel = container.querySelector<HTMLElement>(
      '[data-tab-id="2"] span.truncate',
    );
    expect(previewLabel?.className).toContain("italic");
    expect(previewLabel?.className).toContain("px-1");
    expect(previewLabel?.className).toContain("-mx-1");
    expect(pinnedLabel?.className).not.toContain("italic");
    expect(pinnedLabel?.className).not.toContain("px-1");
  });
});
