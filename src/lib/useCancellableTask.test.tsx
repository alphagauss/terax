/**
 * 本文件测试标签页级可中止长任务 Hook 的延迟显示中止、手动取消与卸载自动取消不变量。
 */

// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type TabTaskHandle, useCancellableTask } from "./useCancellableTask";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  vi.useRealTimers();
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("useCancellableTask", () => {
  it("reveals cancel after delay, aborts on manual cancel, and aborts on unmount", async () => {
    vi.useFakeTimers();
    const box: {
      latest: TabTaskHandle | null;
      observedSignal: AbortSignal | null;
      unmountSignal: AbortSignal | null;
    } = {
      latest: null,
      observedSignal: null,
      unmountSignal: null,
    };

    function Harness() {
      box.latest = useCancellableTask();
      return null;
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<Harness />));

    let pendingPromise: Promise<unknown> | null = null;
    act(() => {
      pendingPromise =
        box.latest?.run(
          ({ signal }) => {
            box.observedSignal = signal;
            return new Promise(() => {});
          },
          { label: "Working", cancelDelayMs: 1000 },
        ) ?? null;
    });

    expect(box.latest?.running).toBe(true);
    expect(box.latest?.canCancel).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(box.latest?.canCancel).toBe(true);

    act(() => {
      box.latest?.cancel();
    });
    expect(box.observedSignal?.aborted).toBe(true);
    expect(box.latest?.running).toBe(false);
    expect(await pendingPromise).toEqual({ status: "cancelled" });

    // 组件卸载（如关闭标签页）必须自动中止正在运行的任务。
    act(() => {
      void box.latest?.run(
        ({ signal }) => {
          box.unmountSignal = signal;
          return new Promise(() => {});
        },
        { label: "Second task", cancelDelayMs: 500 },
      );
    });
    expect(box.unmountSignal?.aborted).toBe(false);
    act(() => root?.unmount());
    root = null;
    expect(box.unmountSignal?.aborted).toBe(true);
  });
});
