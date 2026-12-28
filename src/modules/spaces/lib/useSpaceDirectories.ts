/** 统一当前环境中的 Space 目录选择、授权与按绝对路径跳转或创建。 */
import { native } from "@/modules/ai/lib/native";
import { documentEventPath } from "@/lib/pathIdentity";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { reportError } from "@/lib/errors";
import { findSpaceByRoot, normalizeSpaceRoot, useSpaces } from "./useSpaces";

/** 目录校验成功后才授权；WSL 保留发行版路径，不使用授权接口返回的宿主路径。 */
export async function prepareSpaceDirectory(path: string): Promise<string> {
  const workspace = currentWorkspaceEnv();
  const canonical = documentEventPath(
    workspace,
    await native.canonicalize(path),
  );
  const stat = await invoke<{ kind: string }>("fs_stat", {
    path: canonical,
    workspace,
  });
  if (stat.kind !== "dir") throw new Error("not-directory");
  await native.workspaceAuthorize(canonical);
  return normalizeSpaceRoot(canonical);
}

export function useSpaceDirectories(
  createWorkbench: (spaceId: string) => void,
  ensureWorkspaceReady: () => Promise<string | null>,
) {
  const { t } = useTranslation("spaces");
  const [request, setRequest] = useState<object | null>(null);
  const requestRef = useRef(request);
  requestRef.current = request;

  const openSpaceForRoot = useCallback(
    (root: string) => {
      const store = useSpaces.getState();
      const existing = findSpaceByRoot(store.spaces, root);
      if (existing) {
        store.setActive(existing.id);
        return existing.id;
      }
      const space = store.create({ root });
      createWorkbench(space.id);
      store.setActive(space.id);
      return space.id;
    },
    [createWorkbench],
  );

  const openDirectory = useCallback(
    async (
      path: string,
      isCurrent: () => boolean = () => true,
    ): Promise<boolean> => {
      try {
        if (!(await ensureWorkspaceReady()) || !isCurrent()) return false;
        const root = await prepareSpaceDirectory(path);
        if (!isCurrent()) return false;
        openSpaceForRoot(root);
        return true;
      } catch (error) {
        if (isCurrent())
          reportError(t("directoryFailed"), {
            description:
              error instanceof Error && error.message === "not-directory"
                ? t("directoryInvalid")
                : String(error),
          });
        return false;
      }
    },
    [ensureWorkspaceReady, openSpaceForRoot, t],
  );

  /** 系统打开目录按绝对路径复用已有项目 Space，未命中则新建绑定 Space。 */
  const openDirectories = useCallback(
    async (paths: string[]) => {
      for (const path of paths) {
        try {
          const root = await prepareSpaceDirectory(path);
          openSpaceForRoot(root);
        } catch (error) {
          reportError(t("directoryFailed"), { error });
        }
      }
    },
    [openSpaceForRoot, t],
  );

  const chooseDirectory = useCallback(async () => {
    if (currentWorkspaceEnv().kind !== "local") {
      const next = {};
      requestRef.current = next;
      setRequest(next);
      return;
    }
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: t("openFolder"),
      });
      if (typeof selected === "string")
        await openDirectory(selected.replace(/\\/g, "/"));
    } catch (error) {
      reportError(t("directoryFailed"), { error });
    }
  }, [openDirectory, t]);

  const closeDialog = useCallback(() => {
    requestRef.current = null;
    setRequest(null);
  }, []);

  const submitDialog = useCallback(
    async (path: string) => {
      const current = requestRef.current;
      if (!current) return;
      if (await openDirectory(path, () => requestRef.current === current))
        closeDialog();
    },
    [closeDialog, openDirectory],
  );

  return {
    openDirectory,
    openDirectories,
    chooseDirectory,
    request,
    closeDialog,
    submitDialog,
  };
}
