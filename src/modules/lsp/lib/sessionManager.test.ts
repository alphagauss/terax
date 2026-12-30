import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { acquireDocExtension } from "./sessionManager";
import { useLspRuntimeStore } from "./runtimeStore";
import { TauriLspTransport } from "./transport";

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (command: string) =>
    command === "lsp_resolve_root" ? "/project" : 42,
  ),
}));
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => ({ kind: "local" }),
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: {
    subscribe: vi.fn(),
    getState: () => ({ lspActivation: { test: "enabled" } }),
  },
}));
vi.mock("@/lib/errors", () => ({ reportError: vi.fn() }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("./detect", () => ({ detectBinary: async () => true }));
vi.mock("./presets", () => ({
  serverForLanguage: () => ({ id: "test", command: "server", rootMarkers: [] }),
}));
vi.mock("./client", () => ({
  TeraxLspClient: class {
    initializePromise = Promise.resolve();
    ready = false;
    close = vi.fn();
  },
}));

it("初始化失败不保留运行中会话，下一次打开重新启动", async () => {
  vi.useFakeTimers();
  try {
    for (let i = 1; i <= 2; i++) {
      expect(await acquireDocExtension("/project/a.ts", "ts")).toBeNull();
      expect(useLspRuntimeStore.getState().sessions).toEqual({});
      expect(
        vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "lsp_kill"),
      ).toHaveLength(i);
    }
  } finally {
    vi.useRealTimers();
  }
});

it("启动中关闭只回收一次", async () => {
  vi.mocked(invoke).mockClear();
  const transport = new TauriLspTransport();
  const started = transport.start({
    command: "server",
    root: "/project",
    args: [],
  });
  transport.close();
  await expect(started).rejects.toThrow("closed");
  expect(
    vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "lsp_kill"),
  ).toEqual([["lsp_kill", { id: 42 }]]);
});
