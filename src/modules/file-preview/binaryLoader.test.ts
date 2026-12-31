/**
 * 本文件测试跨工作区预览二进制读取、分级上限拦截与「仍要打开」能力判断。
 */

import type { WorkspaceEnv } from "@/modules/workspace";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadPreviewBinary,
  PREVIEW_BINARY_FORCE_BYTES,
  parseTooLargeError,
} from "./binaryLoader";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => tauri);

beforeEach(() => {
  tauri.invoke.mockReset();
});

describe("binaryLoader", () => {
  it("parses structured FILE_TOO_LARGE errors", () => {
    expect(parseTooLargeError("FILE_TOO_LARGE:60000000:52428800")).toEqual({
      size: 60_000_000,
      limit: 52_428_800,
    });
    expect(parseTooLargeError("permission denied")).toBeNull();
  });

  it("maps the native size limit and marks canForce up to 200 MB", async () => {
    tauri.invoke.mockRejectedValueOnce("FILE_TOO_LARGE:83886080:52428800");

    const forceable = await loadPreviewBinary(
      "/tmp/large.pdf",
      { kind: "local" },
      undefined,
      50 * 1024 * 1024,
    );

    expect(forceable).toEqual({
      kind: "toolarge",
      size: 80 * 1024 * 1024,
      limit: 50 * 1024 * 1024,
      canForce: true,
    });
    expect(tauri.invoke).toHaveBeenCalledOnce();

    tauri.invoke.mockRejectedValueOnce(
      `FILE_TOO_LARGE:${PREVIEW_BINARY_FORCE_BYTES + 1}:${PREVIEW_BINARY_FORCE_BYTES}`,
    );
    const beyondHardLimit = await loadPreviewBinary(
      "/tmp/extreme.pdf",
      { kind: "local" },
      undefined,
      PREVIEW_BINARY_FORCE_BYTES,
    );
    expect(beyondHardLimit).toEqual({
      kind: "toolarge",
      size: PREVIEW_BINARY_FORCE_BYTES + 1,
      limit: PREVIEW_BINARY_FORCE_BYTES,
      canForce: false,
    });
  });

  it.each<WorkspaceEnv>([
    { kind: "local" },
    { kind: "wsl", distro: "Ubuntu" },
    { kind: "ssh", profileId: "remote" },
  ])("reads one binary snapshot in the $kind workspace", async (workspace) => {
    const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
    tauri.invoke.mockResolvedValueOnce(buffer);
    const path = "/work/report.docx";

    expect(await loadPreviewBinary(path, workspace, undefined, 1024)).toEqual({
      kind: "ok",
      buffer,
      size: 4,
    });
    expect(tauri.invoke).toHaveBeenCalledExactlyOnceWith("fs_read_binary_raw", {
      path,
      workspace,
      maxBytes: 1024,
    });
  });

  it("skips native reading after cancellation", async () => {
    expect(
      await loadPreviewBinary(
        "/work/report.docx",
        { kind: "local" },
        AbortSignal.abort(),
      ),
    ).toEqual({
      kind: "error",
      message: "Aborted",
    });
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
