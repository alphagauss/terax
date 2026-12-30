/**
 * 本文件锁定双模式文本视图的默认源码态、脏状态切换保护及非 UTF-8 CSV 原始字节回落。
 */

// @vitest-environment happy-dom

import type { EditorTab } from "@/modules/workbench/types";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DualModeFileView } from "./DualModeFileView";

const mockDocState = vi.hoisted(() => ({
  doc: { status: "ready", content: '{"ok":true}', size: 11 } as
    | { status: "ready"; content: string; size: number }
    | { status: "binary"; size: number },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/modules/editor", () => ({
  EditorView: ({
    tab,
    onDirtyChange,
  }: {
    tab: EditorTab;
    onDirtyChange: (id: number, dirty: boolean) => void;
  }) => (
    <div data-testid="mock-editor" data-path={tab.path}>
      <button
        type="button"
        data-testid="mark-dirty"
        onClick={() => onDirtyChange(tab.id, true)}
      >
        dirty
      </button>
    </div>
  ),
}));

vi.mock("@/modules/editor/lib/useDocument", () => ({
  useDocument: () => ({
    doc: mockDocState.doc,
    dirty: false,
  }),
}));

vi.mock("./FileViewerPreview", () => ({
  FileViewerPreview: ({
    path,
    textContent,
  }: {
    path: string;
    textContent?: string;
  }) => (
    <div
      data-testid="mock-file-viewer"
      data-path={path}
      data-raw-bytes={textContent === undefined ? "true" : "false"}
    />
  ),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  mockDocState.doc = { status: "ready", content: '{"ok":true}', size: 11 };
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const sampleTab: EditorTab = {
  id: 1,
  spaceId: "default",
  title: "config.json",
  kind: "editor",
  path: "/workspace/config.json",
  dirty: false,
  preview: false,
};

describe("DualModeFileView", () => {
  it("opens in raw mode by default, disables preview while dirty, and toggles when clean", async () => {
    const onDirtyChange = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <DualModeFileView
          tab={sampleTab}
          renderer="json"
          visible={true}
          focused={true}
          registerHandle={vi.fn()}
          onDirtyChange={onDirtyChange}
          onCloseTab={vi.fn()}
        />,
      );
    });

    expect(
      container.querySelector('[data-testid="mock-editor"]'),
    ).not.toBeNull();
    const toggle = container.querySelector(
      "button.document-view-toggle",
    ) as HTMLButtonElement;
    expect(toggle.dataset.locked).toBeUndefined();
    expect(toggle.disabled).toBe(false);

    // 标脏后禁用切回预览，外部保存同步 dirty=false 后恢复可切换。
    const dirtyButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="mark-dirty"]',
    );
    expect(dirtyButton).not.toBeNull();
    act(() => {
      dirtyButton?.click();
    });
    expect(onDirtyChange).toHaveBeenCalledWith(1, true);
    expect(toggle.disabled).toBe(true);

    act(() => {
      root?.render(
        <DualModeFileView
          tab={{ ...sampleTab, dirty: true }}
          renderer="json"
          visible={true}
          focused={true}
          registerHandle={vi.fn()}
          onDirtyChange={onDirtyChange}
          onCloseTab={vi.fn()}
        />,
      );
    });
    act(() => {
      root?.render(
        <DualModeFileView
          tab={{ ...sampleTab, dirty: false }}
          renderer="json"
          visible={true}
          focused={true}
          registerHandle={vi.fn()}
          onDirtyChange={onDirtyChange}
          onCloseTab={vi.fn()}
        />,
      );
    });
    expect(toggle.disabled).toBe(false);

    await act(async () => {
      toggle.click();
    });
    expect(toggle.dataset.locked).toBe("true");
    expect(container.querySelector('[data-testid="mock-editor"]')).toBeNull();

    act(() => {
      toggle.click();
    });
    expect(toggle.dataset.locked).toBeUndefined();
    expect(
      container.querySelector('[data-testid="mock-editor"]'),
    ).not.toBeNull();
  });

  it("falls back to raw-byte FileViewerPreview for non-UTF-8 CSV files", async () => {
    mockDocState.doc = { status: "binary", size: 64 };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <DualModeFileView
          tab={{ ...sampleTab, title: "gbk.csv", path: "/workspace/gbk.csv" }}
          renderer="csv"
          visible={true}
          focused={true}
          registerHandle={vi.fn()}
          onDirtyChange={vi.fn()}
          onCloseTab={vi.fn()}
        />,
      );
    });

    const toggle = container.querySelector(
      "button.document-view-toggle",
    ) as HTMLButtonElement;
    await act(async () => {
      toggle.click();
    });

    const viewer = container.querySelector(
      '[data-testid="mock-file-viewer"]',
    ) as HTMLElement | null;
    expect(viewer?.dataset.path).toBe("/workspace/gbk.csv");
    expect(viewer?.dataset.rawBytes).toBe("true");
  });
});
