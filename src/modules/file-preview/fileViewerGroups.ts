/**
 * 本文件定义 `@file-viewer` 隔离渲染器支持的格式分组。
 *
 * 宿主路由与独立 iframe 入口共用同一份扩展名清单，避免前后端分流与渲染器加载出现漂移。
 */

export type FileViewerGroupId =
  | "word"
  | "spreadsheet"
  | "presentation"
  | "pdf"
  | "ofd"
  | "iwork"
  | "archive"
  | "data"
  | "epub"
  | "chm"
  | "email"
  | "mindmap"
  | "image";

type FileViewerGroup = {
  readonly id: FileViewerGroupId;
  readonly extensions: readonly string[];
};

const FILE_VIEWER_GROUPS: readonly FileViewerGroup[] = [
  {
    id: "word",
    extensions: [
      "docx",
      "docm",
      "dotx",
      "dotm",
      "doc",
      "dot",
      "rtf",
      "odt",
      "odp",
    ],
  },
  {
    id: "spreadsheet",
    extensions: [
      "xlsx",
      "xltx",
      "xlsm",
      "xlsb",
      "xls",
      "xlt",
      "xla",
      "xlam",
      "xltm",
      "ods",
      "fods",
      "dbf",
      "csv",
      "tsv",
    ],
  },
  {
    id: "presentation",
    extensions: ["ppt", "pot", "pptx", "pptm", "potx", "potm", "ppsx", "ppsm"],
  },
  {
    id: "pdf",
    extensions: ["pdf"],
  },
  {
    id: "ofd",
    extensions: ["ofd"],
  },
  {
    id: "iwork",
    extensions: ["pages", "numbers", "key"],
  },
  {
    id: "archive",
    extensions: [
      "zip",
      "zipx",
      "7z",
      "rar",
      "tar",
      "gz",
      "gzip",
      "tgz",
      "bz2",
      "bzip2",
      "tbz",
      "tbz2",
      "xz",
      "txz",
      "lzma",
      "zst",
      "tzst",
      "cab",
      "ar",
      "cpio",
      "iso",
      "xar",
      "lha",
      "lzh",
      "jar",
      "war",
      "ear",
      "apk",
      "cbz",
      "cbr",
    ],
  },
  {
    id: "data",
    extensions: [
      "ttf",
      "otf",
      "woff",
      "woff2",
      "psd",
      "ai",
      "eps",
      "sqlite",
      "wasm",
      "parquet",
      "avro",
      "webarchive",
    ],
  },
  {
    id: "epub",
    extensions: ["epub", "fb2", "umd"],
  },
  {
    id: "chm",
    extensions: ["chm"],
  },
  {
    id: "email",
    extensions: ["eml", "msg", "mbox"],
  },
  {
    id: "mindmap",
    extensions: ["xmind"],
  },
  {
    id: "image",
    extensions: ["heic", "heif", "tif", "tiff", "bmp", "jxl"],
  },
];

const EXTENSION_TO_GROUP = new Map<string, FileViewerGroupId>();
for (const group of FILE_VIEWER_GROUPS) {
  for (const ext of group.extensions) {
    EXTENSION_TO_GROUP.set(ext, group.id);
  }
}

/** 提取小写文件扩展名（不含点）；无扩展名返回空字符串。 */
export function extractFileExtension(pathOrName: string): string {
  const clean = pathOrName.split(/[?#]/)[0] ?? "";
  const base = clean.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** 根据文件名或路径解析对应的 `@file-viewer` 渲染器分组。 */
export function resolveFileViewerGroup(
  pathOrName: string,
): FileViewerGroupId | null {
  const ext = extractFileExtension(pathOrName);
  return ext ? (EXTENSION_TO_GROUP.get(ext) ?? null) : null;
}
