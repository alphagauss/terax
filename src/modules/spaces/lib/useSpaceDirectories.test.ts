// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceEnv } from "@/modules/workspace";
import { DEFAULT_SPACE_ID } from "@/modules/workbench/types";

const mocks = vi.hoisted(() => ({
  env: { kind: "local" } as WorkspaceEnv,
  canonicalize: vi.fn(),
  authorize: vi.fn(),
  invoke: vi.fn(),
  picker: vi.fn(),
  error: vi.fn(),
  createWorkbench: vi.fn(),
  ready: vi.fn(),
  t: (key: string) => key,
}));
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => mocks.env,
}));
vi.mock("@/modules/workspace-process", () => ({
  setWorkspaceValue: vi.fn(async () => {}),
  deleteWorkspaceValue: vi.fn(async () => {}),
}));
vi.mock("@/modules/ai/lib/native", () => ({
  native: {
    canonicalize: mocks.canonicalize,
    workspaceAuthorize: mocks.authorize,
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.picker }));
vi.mock("@/i18n", () => ({ default: { t: mocks.t } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));

vi.mock("@/lib/errors", () => ({ reportError: mocks.error }));
vi.mock("@/lib/platform", () => ({ IS_WINDOWS: true }));

import {
  prepareSpaceDirectory,
  useSpaceDirectories,
} from "./useSpaceDirectories";
import { createDefaultSpace, useSpaces } from "./useSpaces";

let root: ReturnType<typeof createRoot> | null = null;
let directories: ReturnType<typeof useSpaceDirectories>;
function Harness() {
  directories = useSpaceDirectories(mocks.createWorkbench, mocks.ready);
  return null;
}
beforeEach(async () => {
  vi.resetAllMocks();
  mocks.env = { kind: "local" };
  mocks.ready.mockResolvedValue("/home");
  mocks.canonicalize.mockImplementation(async (path: string) => path);
  mocks.invoke.mockResolvedValue({ kind: "dir" });
  mocks.authorize.mockResolvedValue("/authorized");
  useSpaces.setState({
    spaces: [createDefaultSpace()],
    activeId: DEFAULT_SPACE_ID,
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root?.render(createElement(Harness)));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

describe("Space directory actions", () => {
  it("jumps to the existing project space when opening a bound path through any entry", async () => {
    const store = useSpaces.getState();
    const project = store.create({ root: "C:/work/project" });
    const other = store.create({ root: "C:/work/other" });
    store.rename(project.id, "My project");
    store.setActive(other.id);

    await act(async () => {
      await directories.openDirectory("c:/WORK/PROJECT/");
    });
    expect(useSpaces.getState().activeId).toBe(project.id);
    expect(useSpaces.getState().spaces).toHaveLength(3);
    expect(useSpaces.getState().spaces[1]).toMatchObject({
      id: project.id,
      name: "My project",
    });

    store.setActive(DEFAULT_SPACE_ID);
    mocks.picker.mockResolvedValue("C:\\work\\project");
    await act(async () => directories.chooseDirectory());
    expect(useSpaces.getState().activeId).toBe(project.id);

    store.setActive(other.id);
    await act(async () => directories.openDirectories(["c:/work/PROJECT"]));
    expect(useSpaces.getState().activeId).toBe(project.id);
    expect(mocks.createWorkbench).not.toHaveBeenCalled();
  });

  it("creates distinct spaces for new directories and subdirectories without duplicating exact paths", async () => {
    await act(async () =>
      directories.openDirectories([
        "/project",
        "/project/child",
        "/other",
        "/project/",
      ]),
    );
    const spaces = useSpaces.getState().spaces;
    expect(spaces).toHaveLength(4);
    expect(spaces.slice(1)).toMatchObject([
      { root: "/project", name: "project" },
      { root: "/project/child", name: "child" },
      { root: "/other", name: "other" },
    ]);
    expect(useSpaces.getState().activeId).toBe(spaces[1].id);
    expect(mocks.createWorkbench.mock.calls.map(([id]) => id)).toEqual(
      spaces.slice(1).map((space) => space.id),
    );
  });

  it("continues opening system directories after a failed path without creating its Space", async () => {
    mocks.authorize.mockRejectedValueOnce(new Error("Access denied"));
    await act(async () => directories.openDirectories(["/denied", "/valid"]));
    expect(useSpaces.getState().spaces).toHaveLength(2);
    expect(useSpaces.getState().spaces[1].root).toBe("/valid");
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });

  it("opens a picked directory in a new bound space and opens a different directory as another space", async () => {
    mocks.picker.mockResolvedValue("C:\\work\\project");
    await act(async () => directories.chooseDirectory());
    const first = useSpaces.getState().spaces[1];
    expect(first).toMatchObject({
      root: "c:/work/project",
      name: "project",
    });
    expect(useSpaces.getState().activeId).toBe(first.id);
    expect(mocks.createWorkbench).toHaveBeenCalledExactlyOnceWith(first.id);
    expect(mocks.authorize).toHaveBeenCalledWith("C:/work/project");

    await act(async () => {
      await directories.openDirectory("/work/other");
    });
    const second = useSpaces.getState().spaces[2];
    expect(useSpaces.getState().spaces).toHaveLength(3);
    expect(first.root).toBe("c:/work/project");
    expect(second).toMatchObject({
      root: "/work/other",
      name: "other",
    });
    expect(useSpaces.getState().activeId).toBe(second.id);
    expect(mocks.createWorkbench).toHaveBeenCalledTimes(2);
  });

  it("does not create spaces for cancelled pickers, non-directories or denied authorization", async () => {
    mocks.picker.mockResolvedValue(null);
    await act(async () => directories.chooseDirectory());
    mocks.invoke.mockResolvedValue({ kind: "file" });
    await act(async () => {
      await directories.openDirectory("/file");
    });
    expect(mocks.authorize).not.toHaveBeenCalled();
    mocks.invoke.mockResolvedValue({ kind: "dir" });
    mocks.authorize.mockRejectedValue(new Error("Access denied"));
    await act(async () => {
      await directories.openDirectory("/denied");
    });
    expect(useSpaces.getState().spaces).toHaveLength(1);
    expect(mocks.createWorkbench).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledTimes(2);
  });

  it.each<WorkspaceEnv>([
    { kind: "wsl", distro: "Ubuntu" },
    { kind: "ssh", profileId: "server" },
  ])("uses a cancellable environment dialog for $kind", async (env) => {
    mocks.env = env;
    await act(async () => directories.chooseDirectory());
    expect(mocks.picker).not.toHaveBeenCalled();
    expect(directories.request).not.toBeNull();
    let finish: (path: string) => void = () => {};
    mocks.canonicalize.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    let pending: Promise<void>;
    await act(async () => {
      pending = directories.submitDialog("/project");
    });
    await act(async () => directories.closeDialog());
    finish("/project");
    await act(async () => pending);
    expect(useSpaces.getState().spaces).toHaveLength(1);
  });

  it("converts WSL canonical UNC paths back to Linux before persisting or authorizing", async () => {
    mocks.env = { kind: "wsl", distro: "Ubuntu" };
    mocks.canonicalize.mockResolvedValue(
      "//wsl.localhost/Ubuntu/home/me/project",
    );
    expect(await prepareSpaceDirectory("/home/me/project")).toBe(
      "/home/me/project",
    );
    expect(mocks.invoke).toHaveBeenCalledWith("fs_stat", {
      path: "/home/me/project",
      workspace: mocks.env,
    });
    expect(mocks.authorize).toHaveBeenCalledWith("/home/me/project");
  });
});

it("uses the native canonical path when opening a home-relative Space", async () => {
  mocks.env = { kind: "ssh", profileId: "remote" };
  mocks.canonicalize.mockResolvedValue("/home/login/project");
  expect(await prepareSpaceDirectory("~/project")).toBe("/home/login/project");
  expect(mocks.canonicalize).toHaveBeenCalledWith("~/project");
  expect(mocks.authorize).toHaveBeenCalledWith("/home/login/project");
});
