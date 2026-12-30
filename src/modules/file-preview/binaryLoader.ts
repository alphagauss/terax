/**
 * 本文件封装跨工作区（Local / WSL / SSH）的预览二进制读取逻辑。
 *
 * Local 与 WSL 优先通过 `asset://` 零拷贝读取，SSH 及回退路径使用 Tauri 原生二进制响应
 * `fs_read_binary_raw`，避免大文件经 JSON 数组序列化造成卡顿与内存膨胀。
 * 默认读取上限为 50 MB；用户显式选择「仍要打开」时放宽至 200 MB 硬上限。
 */

import type { WorkspaceEnv } from "@/modules/workspace";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

/** 二进制预览默认安全读取上限（50 MB）。 */
export const PREVIEW_BINARY_DEFAULT_BYTES = 50 * 1024 * 1024;

/** 用户点击「仍要打开」时的二进制预览硬上限（200 MB），与后端保持一致。 */
export const PREVIEW_BINARY_FORCE_BYTES = 200 * 1024 * 1024;

type FileStat = {
  size: number;
  mtime: number;
  kind: "file" | "dir" | "symlink";
};

export type PreviewBinaryLoadResult =
  | { kind: "ok"; buffer: ArrayBuffer; size: number }
  | { kind: "toolarge"; size: number; limit: number; canForce: boolean }
  | { kind: "error"; message: string };

/** 解析后端返回的结构化超限错误 `FILE_TOO_LARGE:<size>:<limit>`。 */
export function parseTooLargeError(
  error: unknown,
): { size: number; limit: number } | null {
  const text = error instanceof Error ? error.message : String(error);
  const match = text.match(/FILE_TOO_LARGE:(\d+):(\d+)/);
  if (!match) return null;
  const size = Number(match[1]);
  const limit = Number(match[2]);
  if (!Number.isFinite(size) || !Number.isFinite(limit)) return null;
  return { size, limit };
}

function makeTooLarge(
  size: number,
  limit: number,
): Extract<PreviewBinaryLoadResult, { kind: "toolarge" }> {
  return {
    kind: "toolarge",
    size,
    limit,
    canForce:
      limit < PREVIEW_BINARY_FORCE_BYTES && size <= PREVIEW_BINARY_FORCE_BYTES,
  };
}

function toArrayBuffer(raw: unknown): ArrayBuffer {
  if (raw instanceof ArrayBuffer) return raw;
  if (ArrayBuffer.isView(raw)) {
    const copy = new Uint8Array(raw.byteLength);
    copy.set(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
    return copy.buffer;
  }
  if (Array.isArray(raw)) {
    return new Uint8Array(raw).buffer;
  }
  throw new Error("Unexpected binary IPC payload");
}

async function readViaBinaryIpc(
  path: string,
  workspace: WorkspaceEnv,
  maxBytes: number,
): Promise<ArrayBuffer> {
  const raw = await invoke<ArrayBuffer>("fs_read_binary_raw", {
    path,
    workspace,
    maxBytes,
  });
  return toArrayBuffer(raw);
}

/** 读取指定文件的二进制字节，支持取消信号与分级大小上限保护。 */
export async function loadPreviewBinary(
  path: string,
  workspace: WorkspaceEnv,
  signal?: AbortSignal,
  maxBytes = PREVIEW_BINARY_DEFAULT_BYTES,
): Promise<PreviewBinaryLoadResult> {
  const effectiveLimit = Math.min(maxBytes, PREVIEW_BINARY_FORCE_BYTES);
  try {
    if (workspace.kind !== "ssh") {
      const stat = await invoke<FileStat | null>("fs_stat", {
        path,
        workspace,
        missingOk: false,
      });
      if (signal?.aborted) {
        return { kind: "error", message: "Aborted" };
      }
      if (stat && stat.size > effectiveLimit) {
        return makeTooLarge(stat.size, effectiveLimit);
      }

      const hostPath =
        workspace.kind === "wsl"
          ? await invoke<string>("fs_canonicalize", { path, workspace })
          : path;
      if (signal?.aborted) {
        return { kind: "error", message: "Aborted" };
      }

      try {
        const assetUrl = convertFileSrc(hostPath);
        const response = await fetch(assetUrl, { signal });
        if (response.ok) {
          const buffer = await response.arrayBuffer();
          if (buffer.byteLength > effectiveLimit) {
            return makeTooLarge(buffer.byteLength, effectiveLimit);
          }
          return { kind: "ok", buffer, size: buffer.byteLength };
        }
      } catch (fetchError) {
        if (signal?.aborted) {
          return { kind: "error", message: "Aborted" };
        }
        // 非 Tauri 资产协议环境或协议不可用时回退到原生二进制 IPC。
        void fetchError;
      }
    }

    const buffer = await readViaBinaryIpc(path, workspace, effectiveLimit);
    if (signal?.aborted) {
      return { kind: "error", message: "Aborted" };
    }
    if (buffer.byteLength > effectiveLimit) {
      return makeTooLarge(buffer.byteLength, effectiveLimit);
    }
    return { kind: "ok", buffer, size: buffer.byteLength };
  } catch (error) {
    const tooLarge = parseTooLargeError(error);
    if (tooLarge) {
      return makeTooLarge(tooLarge.size, tooLarge.limit);
    }
    return {
      kind: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
