// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FileViewerPreview } from "./FileViewerPreview";
import type { mountFileViewerFrame } from "./frameHost";

const mocks = vi.hoisted(() => {
  const buffer = new ArrayBuffer(4);
  return {
    workspace: { kind: "local" },
    invoke: vi.fn<(command: string) => Promise<void>>(),
    listeners: new Map<string, (event: { payload: unknown }) => void>(),
    read: vi.fn(async () => ({ kind: "ok" as const, buffer, size: 4 })),
    dispose: vi.fn(),
    mount: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (
      name: string,
      listener: (event: { payload: unknown }) => void,
    ) => {
      mocks.listeners.set(name, listener);
      return vi.fn();
    },
  }),
}));

vi.mock("@/modules/workspace", async () => ({
  workspaceScopeKey: (await import("@/modules/workspace/env"))
    .workspaceScopeKey,
  useWorkspaceEnvStore: () => mocks.workspace,
}));
vi.mock("@/modules/remote", () => ({
  useRemoteRuntimeStore: { subscribe: vi.fn() },
}));
vi.mock("@/modules/file-actions/actions", () => ({
  openSystemFile: vi.fn(),
}));
vi.mock("@/modules/theme/ThemeProvider", () => ({
  useTheme: () => ({ resolvedMode: "light" }),
}));
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "en" } }) };
});
vi.mock("./binaryLoader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./binaryLoader")>()),
  loadPreviewBinary: mocks.read,
}));
vi.mock("./frameHost", () => ({ mountFileViewerFrame: mocks.mount }));

it("reads once after watch registration and reloads only when the visible file changes", async () => {
  let registerWatch!: () => void;
  let finishInitialRender!: () => void;
  const registered = new Promise<void>((resolve) => {
    registerWatch = resolve;
  });
  const initialRender = new Promise<void>((resolve) => {
    finishInitialRender = resolve;
  });
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "fs_watch_add") await registered;
  });
  mocks.mount.mockImplementation(
    async ({
      loadSource,
      onReadable,
    }: Parameters<typeof mountFileViewerFrame>[0]) => {
      const initial = mocks.mount.mock.calls.length === 1;
      await loadSource();
      const mounted = { dispose: mocks.dispose, setTheme: vi.fn() };
      if (initial) {
        onReadable(mounted);
        await initialRender;
      }
      return { kind: "ready", mounted };
    },
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const path = "C:/work/report.docx";
  const render = (visible: boolean) =>
    root.render(<FileViewerPreview path={path} visible={visible} />);
  const notifyChange = () => {
    mocks.listeners.get("fs:changed")?.({ payload: { paths: [path] } });
  };

  try {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await act(async () => render(true));
    expect(mocks.mount).toHaveBeenCalledOnce();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(container.querySelector(".opacity-0")).not.toBeNull();

    await act(async () => {
      notifyChange();
      registerWatch();
    });
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(container.querySelector(".opacity-0")).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();

    await act(async () => notifyChange());
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.dispose).toHaveBeenCalledOnce();
    await act(async () => finishInitialRender());

    await act(async () => render(false));
    await act(async () => notifyChange());
    expect(mocks.read).toHaveBeenCalledTimes(2);

    await act(async () => render(true));
    expect(mocks.read).toHaveBeenCalledTimes(3);
  } finally {
    registerWatch();
    finishInitialRender();
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("delays the loading overlay by 250 ms across formats and shows format metadata", async () => {
  const finish: (() => void)[] = [];
  mocks.mount.mockImplementation(
    async ({
      loadSource,
      onReadable,
    }: Parameters<typeof mountFileViewerFrame>[0]) => {
      await loadSource();
      return new Promise((resolve) => {
        const mounted = { dispose: vi.fn(), setTheme: vi.fn() };
        finish.push(() => {
          onReadable(mounted);
          resolve({ kind: "ready", mounted });
        });
      });
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (file: string) =>
    root.render(
      <FileViewerPreview path={`C:/work/${file}`} textContent="" visible />,
    );
  const overlay = () => container.querySelector('[role="status"]');

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  try {
    await act(async () => render("fast.xlsx"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
      finish[0]();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(overlay()).toBeNull();

    await act(async () => render("slow.xlsx"));
    await act(async () => vi.advanceTimersByTimeAsync(249));
    expect(overlay()).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(overlay()?.textContent).toContain("XLSX");
    expect(overlay()?.textContent).toContain("groups.spreadsheet");
    expect(overlay()?.textContent).toContain("parsingSpreadsheet");
    expect(overlay()?.textContent).toContain("slow.xlsx");
    await act(async () => finish[1]());
    expect(overlay()).toBeNull();

    await act(async () => render("spec.pdf"));
    await act(async () => vi.advanceTimersByTimeAsync(249));
    expect(overlay()).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(overlay()?.textContent).toContain("PDF");
    expect(overlay()?.textContent).toContain("groups.pdf");
    expect(overlay()?.textContent).toContain("renderingDocument");
    expect(overlay()?.textContent).toContain("spec.pdf");
    await act(async () => finish[2]());
    expect(overlay()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
