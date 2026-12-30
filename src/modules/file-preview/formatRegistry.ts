/**
 * 本文件统一维护非 Markdown 文件的预览与双模式路由规则。
 *
 * 路由决策仅依赖扩展名，不引入任何重型渲染器代码，确保主窗口启动链路保持轻量。
 */

import {
  extractFileExtension,
  type FileViewerGroupId,
  resolveFileViewerGroup,
} from "./fileViewerGroups";

export type NativeMediaKind = "image" | "video" | "audio";

export type DualModeRendererKind =
  | "json"
  | "csv"
  | "svg"
  | "html"
  | "mermaid"
  | "rtf";

export type FilePreviewRoute =
  | { kind: "native-media"; media: NativeMediaKind }
  | { kind: "dual-mode"; renderer: DualModeRendererKind }
  | { kind: "file-viewer"; group: FileViewerGroupId };

const NATIVE_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "ico",
]);

const NATIVE_VIDEO_EXTENSIONS = new Set(["mp4", "webm", "ogg", "mov"]);

const NATIVE_AUDIO_EXTENSIONS = new Set(["mp3", "wav", "flac", "aac", "m4a"]);

const DUAL_MODE_EXTENSIONS: Record<string, DualModeRendererKind> = {
  json: "json",
  jsonc: "json",
  csv: "csv",
  tsv: "csv",
  svg: "svg",
  html: "html",
  htm: "html",
  mmd: "mermaid",
  mermaid: "mermaid",
  rtf: "rtf",
};

/**
 * 解析文件路径的预览策略。
 *
 * 返回 null 表示按普通代码/文本文件进入 CodeMirror 编辑器；
 * Markdown 仍由独立的 `markdown` 标签类型处理，不在此处分流。
 */
export function resolveFilePreviewRoute(path: string): FilePreviewRoute | null {
  const ext = extractFileExtension(path);
  if (!ext) return null;

  const dualRenderer = DUAL_MODE_EXTENSIONS[ext];
  if (dualRenderer) {
    return { kind: "dual-mode", renderer: dualRenderer };
  }

  if (NATIVE_IMAGE_EXTENSIONS.has(ext)) {
    return { kind: "native-media", media: "image" };
  }
  if (NATIVE_VIDEO_EXTENSIONS.has(ext)) {
    return { kind: "native-media", media: "video" };
  }
  if (NATIVE_AUDIO_EXTENSIONS.has(ext)) {
    return { kind: "native-media", media: "audio" };
  }

  const viewerGroup = resolveFileViewerGroup(path);
  if (viewerGroup) {
    return { kind: "file-viewer", group: viewerGroup };
  }

  return null;
}

/** 判断路径是否属于纯二进制只读预览（不加载 CodeMirror，也不订阅文本共享模型）。 */
export function isReadonlyBinaryPreviewPath(path: string): boolean {
  const route = resolveFilePreviewRoute(path);
  return route?.kind === "native-media" || route?.kind === "file-viewer";
}
