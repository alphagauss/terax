/**
 * 本文件封装跨工作区（Local / WSL / SSH）的预览二进制读取逻辑。
 *
 * 所有工作区统一通过 `fs_read_binary_raw` 读取一次完整快照。
 * 渲染器只接收内存中的字节，翻页和渐进渲染不再访问原文件。
 * 默认读取上限为 50 MB；用户显式选择「仍要打开」时放宽至 200 MB 硬上限。
 */

import type { WorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";

/** 二进制预览默认安全读取上限（50 MB）。 */
export const PREVIEW_BINARY_DEFAULT_BYTES = 50 * 1024 * 1024;

/** 用户点击「仍要打开」时的二进制预览硬上限（200 MB），与后端保持一致。 */
export const PREVIEW_BINARY_FORCE_BYTES = 200 * 1024 * 1024;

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

/** 读取指定文件的二进制字节，支持取消信号与分级大小上限保护。 */
export async function loadPreviewBinary(
  path: string,
  workspace: WorkspaceEnv,
  signal?: AbortSignal,
  maxBytes = PREVIEW_BINARY_DEFAULT_BYTES,
): Promise<PreviewBinaryLoadResult> {
  const effectiveLimit = Math.min(maxBytes, PREVIEW_BINARY_FORCE_BYTES);
  try {
    signal?.throwIfAborted();
    const raw = await invoke<ArrayBuffer>("fs_read_binary_raw", {
      path,
      workspace,
      maxBytes: effectiveLimit,
    });
    signal?.throwIfAborted();
    const buffer = toArrayBuffer(raw);
    if (buffer.byteLength > effectiveLimit) {
      return makeTooLarge(buffer.byteLength, effectiveLimit);
    }
    return { kind: "ok", buffer, size: buffer.byteLength };
  } catch (error) {
    if (signal?.aborted) return { kind: "error", message: "Aborted" };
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
