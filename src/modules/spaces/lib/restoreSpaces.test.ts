// @vitest-environment happy-dom
/** 恢复真实 Space 元数据与空布局时，项目根目录授权不依赖终端页面存在；冷启动目录进入独立项目 Space。 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { WorkbenchState } from "@/modules/workbench/types";

const mocks = vi.hoisted(() => ({
  entries: new Map<string, unknown>(),
  launchDir: null as string | null,
  authorize: vi.fn(async () => "/project"),
  replace: vi.fn(),
  booted: vi.fn(),
}));
vi.mock("@/modules/workspace-process", () => ({
  getWorkspaceEntries: () => new Map(mocks.entries),
  setWorkspaceValue: vi.fn(async () => {}),
  deleteWorkspaceValue: vi.fn(async () => {}),
  currentWorkspaceBootstrap: () => ({ launchDir: mocks.launchDir }),
}));
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => ({ kind: "local" }),
}));
vi.mock("@/modules/ai/lib/native", () => ({
  native: { workspaceAuthorize: mocks.authorize },
}));
vi.mock("@/modules/remote", () => ({
  remoteNative: { setForeground: vi.fn() },
}));
import { createDefaultSpace, useSpaces } from "./useSpaces";
import { useSpacesBoot } from "./useSpacesBoot";

async function runBoot(): Promise<WorkbenchState> {
  let id = 0;
  const allocId = () => ++id;
  const ready = async () => "/home";
  function Harness() {
    useSpacesBoot({
      ready: true,
      allocId,
      replaceWorkbench: mocks.replace,
      markBooted: mocks.booted,
      ensureWorkspaceReady: ready,
      environmentHome: "/home",
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    expect(mocks.replace).toHaveBeenCalledOnce();
    return mocks.replace.mock.calls[0][0] as WorkbenchState;
  } finally {
    await act(async () => root.unmount());
  }
}

it("authorizes bound project roots before restoring empty workbenches and keeps Default unlocked", async () => {
  vi.clearAllMocks();
  mocks.entries.clear();
  mocks.launchDir = null;
  const project = {
    ...createDefaultSpace(),
    id: "project",
    root: "/project",
    name: "My project",
  };
  mocks.entries.set("spaces", [project, createDefaultSpace()]);
  mocks.entries.set("activeSpaceId", project.id);
  mocks.entries.set("spaceState:project", { version: 2, workbench: null });

  const restored = await runBoot();
  expect(mocks.authorize).toHaveBeenCalledExactlyOnceWith("/project");
  expect(restored.tabs).toEqual({});
  expect(Object.keys(restored.spaces)).toEqual(["default", "project"]);
  expect(useSpaces.getState().spaces[0].root).toBeNull();
  expect(useSpaces.getState().spaces[1]).toEqual(project);
  expect(useSpaces.getState().activeId).toBe("project");
  expect(mocks.authorize.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.replace.mock.invocationCallOrder[0],
  );
});

it("creates and activates a bound project Space for a fresh Local launchDir while keeping Default empty", async () => {
  vi.clearAllMocks();
  mocks.entries.clear();
  mocks.launchDir = "/work/demo";

  const restored = await runBoot();
  const spaces = useSpaces.getState().spaces;
  expect(spaces).toHaveLength(2);
  expect(spaces[0]).toMatchObject({ id: "default", root: null });
  expect(spaces[1]).toMatchObject({ name: "demo", root: "/work/demo" });
  expect(useSpaces.getState().activeId).toBe(spaces[1].id);
  expect(mocks.authorize).toHaveBeenCalledExactlyOnceWith("/work/demo");
  const tabs = Object.values(restored.tabs);
  expect(tabs).toHaveLength(1);
  expect(tabs[0]).toMatchObject({
    kind: "terminal",
    spaceId: spaces[1].id,
    cwd: "/work/demo",
  });
});
