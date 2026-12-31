// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import {
  resolveInitialViewerViewOptions,
  type ViewerHandlerContext,
  type ViewerRenderStatus,
  withReadableStatus,
} from "./viewerPolicies";

type TestDisposable = { unmount?: () => void } | undefined;

function createStatusMock() {
  const status = {
    isCurrent: () => true,
    deferReady: vi.fn<() => void>(),
    ready: vi.fn<() => void>(),
  } satisfies ViewerRenderStatus;
  return status;
}

describe("resolveInitialViewerViewOptions", () => {
  it("applies expected initial scale and fit policies per format", () => {
    expect(resolveInitialViewerViewOptions("spreadsheet", "xlsx")).toEqual({
      initialViewState: { scale: 1 },
    });
    expect(resolveInitialViewerViewOptions("pdf", "pdf")).toEqual({
      fit: { mode: "width", maxScale: 1, resize: "until-interaction" },
    });
    expect(resolveInitialViewerViewOptions("iwork", "key")).toEqual({
      fit: { mode: "scale-down", resize: "until-interaction" },
    });
    expect(resolveInitialViewerViewOptions("iwork", "pages")).toEqual({
      fit: { mode: "scale-down", resize: "until-interaction" },
    });
    expect(resolveInitialViewerViewOptions("iwork", "numbers")).toEqual({});
    expect(resolveInitialViewerViewOptions("word", "docx")).toEqual({});
  });
});

describe("withReadableStatus", () => {
  it("defers archive readiness until the built-in loading overlay hides", async () => {
    const target = document.createElement("div");
    const status = createStatusMock();
    const unmount = vi.fn<() => void>();
    const renderer = withReadableStatus(
      {
        handlers: [
          {
            rendererId: "archive",
            async handler(
              _buffer: ArrayBuffer,
              container: HTMLElement,
              _type: string,
              _context?: ViewerHandlerContext,
            ): Promise<TestDisposable> {
              const state = document.createElement("div");
              state.className = "archive-state";
              container.append(state);
              return { unmount };
            },
          },
        ],
      },
      "archive",
    );

    const handle = await renderer.handlers?.[0]?.handler(
      new ArrayBuffer(0),
      target,
      "zip",
      { renderStatus: status },
    );

    expect(status.deferReady).toHaveBeenCalledOnce();
    expect(status.ready).not.toHaveBeenCalled();

    const state = target.querySelector(".archive-state");
    state?.classList.add("archive-hidden");
    await vi.waitFor(() => expect(status.ready).toHaveBeenCalledOnce());

    handle?.unmount?.();
    expect(unmount).toHaveBeenCalledOnce();
  });

  it("defers epub and xmind readiness until hidden or error, and resolves umd immediately", async () => {
    for (const [group, selector, triggerError] of [
      ["epub", ".epub-state", false],
      ["mindmap", ".xmind-state", true],
    ] as const) {
      const target = document.createElement("div");
      const status = createStatusMock();
      const renderer = withReadableStatus(
        {
          handlers: [
            {
              rendererId: group,
              async handler(
                _buffer: ArrayBuffer,
                container: HTMLElement,
                _type: string,
                _context?: ViewerHandlerContext,
              ): Promise<TestDisposable> {
                const state = document.createElement("div");
                state.className = selector.slice(1);
                container.append(state);
                return { unmount: vi.fn<() => void>() };
              },
            },
          ],
        },
        group,
      );

      await renderer.handlers?.[0]?.handler(
        new ArrayBuffer(0),
        target,
        group === "epub" ? "epub" : "xmind",
        { renderStatus: status },
      );

      expect(status.deferReady).toHaveBeenCalledOnce();
      expect(status.ready).not.toHaveBeenCalled();

      const state = target.querySelector<HTMLElement>(selector);
      if (state) {
        if (triggerError) {
          state.classList.add("error");
        } else {
          state.hidden = true;
        }
      }
      await vi.waitFor(() => expect(status.ready).toHaveBeenCalledOnce());
    }

    // UMD / FB2 同属 epub 分组但不渲染 .epub-state，完成后应立即就绪。
    const umdTarget = document.createElement("div");
    const umdStatus = createStatusMock();
    const umdRenderer = withReadableStatus(
      {
        handlers: [
          {
            rendererId: "epub",
            async handler(
              _buffer: ArrayBuffer,
              container: HTMLElement,
              _type: string,
              _context?: ViewerHandlerContext,
            ): Promise<TestDisposable> {
              const state = document.createElement("div");
              state.className = "umd-state";
              state.hidden = true;
              container.append(state);
              return undefined;
            },
          },
        ],
      },
      "epub",
    );
    await umdRenderer.handlers?.[0]?.handler(
      new ArrayBuffer(0),
      umdTarget,
      "umd",
      { renderStatus: umdStatus },
    );
    expect(umdStatus.ready).toHaveBeenCalledOnce();
  });

  it("stops waiting if unmounted before deferred rendering completes", async () => {
    const target = document.createElement("div");
    const status = createStatusMock();
    const renderer = withReadableStatus(
      {
        handlers: [
          {
            rendererId: "archive",
            async handler(
              _buffer: ArrayBuffer,
              container: HTMLElement,
              _type: string,
              _context?: ViewerHandlerContext,
            ): Promise<TestDisposable> {
              const state = document.createElement("div");
              state.className = "archive-state";
              container.append(state);
              return { unmount: vi.fn<() => void>() };
            },
          },
        ],
      },
      "archive",
    );

    const handle = await renderer.handlers?.[0]?.handler(
      new ArrayBuffer(0),
      target,
      "zip",
      { renderStatus: status },
    );
    handle?.unmount?.();
    target.querySelector(".archive-state")?.classList.add("archive-hidden");
    await Promise.resolve();
    expect(status.ready).not.toHaveBeenCalled();
  });
});
