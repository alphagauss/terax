/**
 * 本文件测试跨工作区预览二进制读取、分级上限拦截与「仍要打开」能力判断。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadPreviewBinary,
  parseTooLargeError,
  PREVIEW_BINARY_FORCE_BYTES,
} from "./binaryLoader";

const tauri = vi.hoisted(() => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => tauri);

beforeEach(() => {
  tauri.convertFileSrc.mockClear();
  tauri.invoke.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("binaryLoader", () => {
  it("parses structured FILE_TOO_LARGE errors", () => {
    expect(parseTooLargeError("FILE_TOO_LARGE:60000000:52428800")).toEqual({
      size: 60_000_000,
      limit: 52_428_800,
    });
    expect(parseTooLargeError("permission denied")).toBeNull();
  });

  it("rejects oversized local files before fetching and marks canForce up to 200 MB", async () => {
    tauri.invoke.mockResolvedValueOnce({
      size: 80 * 1024 * 1024,
      mtime: 1,
      kind: "file",
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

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
    expect(fetchSpy).not.toHaveBeenCalled();

    tauri.invoke.mockResolvedValueOnce({
      size: PREVIEW_BINARY_FORCE_BYTES + 1,
      mtime: 1,
      kind: "file",
    });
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

  it("loads local binary via asset protocol when available", async () => {
    const payload = new Uint8Array([1, 2, 3, 4]).buffer;
    tauri.invoke.mockResolvedValue({ size: 4, mtime: 1, kind: "file" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => payload,
      }),
    );

    const result = await loadPreviewBinary("/tmp/doc.pdf", { kind: "local" });

    expect(tauri.convertFileSrc).toHaveBeenCalledWith("/tmp/doc.pdf");
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.size).toBe(4);
    }
  });

  it("loads SSH binary via raw binary IPC and maps structured too-large errors", async () => {
    const raw = new Uint8Array([9, 8, 7]).buffer;
    tauri.invoke.mockResolvedValueOnce(raw);

    const ok = await loadPreviewBinary(
      "/srv/report.xlsx",
      { kind: "ssh", profileId: "prod" },
      undefined,
      1024,
    );
    expect(tauri.invoke).toHaveBeenCalledWith("fs_read_binary_raw", {
      path: "/srv/report.xlsx",
      workspace: { kind: "ssh", profileId: "prod" },
      maxBytes: 1024,
    });
    expect(ok.kind).toBe("ok");

    tauri.invoke.mockRejectedValueOnce("FILE_TOO_LARGE:2048:1024");
    const tooLarge = await loadPreviewBinary(
      "/srv/huge.xlsx",
      { kind: "ssh", profileId: "prod" },
      undefined,
      1024,
    );
    expect(tooLarge).toEqual({
      kind: "toolarge",
      size: 2048,
      limit: 1024,
      canForce: true,
    });
  });
});
