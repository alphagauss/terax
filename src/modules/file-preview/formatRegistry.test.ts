/**
 * 本文件锁定多格式预览路由表的核心分类不变量。
 *
 * 确保双模式文本、原生媒体、隔离二进制预览以及刻意舍弃的冷门格式各归其位。
 */

import { describe, expect, it } from "vitest";
import {
  isReadonlyBinaryPreviewPath,
  resolveFilePreviewRoute,
} from "./formatRegistry";

describe("resolveFilePreviewRoute", () => {
  it.each([
    ["config.json", { kind: "dual-mode", renderer: "json" }],
    ["tsconfig.jsonc", { kind: "dual-mode", renderer: "json" }],
    ["sales.CSV", { kind: "dual-mode", renderer: "csv" }],
    ["metrics.tsv", { kind: "dual-mode", renderer: "csv" }],
    ["logo.svg", { kind: "dual-mode", renderer: "svg" }],
    ["index.html", { kind: "dual-mode", renderer: "html" }],
    ["page.htm", { kind: "dual-mode", renderer: "html" }],
    ["flow.mmd", { kind: "dual-mode", renderer: "mermaid" }],
    ["arch.mermaid", { kind: "dual-mode", renderer: "mermaid" }],
    ["memo.rtf", { kind: "dual-mode", renderer: "rtf" }],
  ] as const)("routes dual-mode text %s", (path, expected) => {
    expect(resolveFilePreviewRoute(path)).toEqual(expected);
    expect(isReadonlyBinaryPreviewPath(path)).toBe(false);
  });

  it.each([
    ["photo.PNG", { kind: "native-media", media: "image" }],
    ["banner.avif", { kind: "native-media", media: "image" }],
    ["clip.mp4", { kind: "native-media", media: "video" }],
    ["voice.m4a", { kind: "native-media", media: "audio" }],
  ] as const)("routes native media %s", (path, expected) => {
    expect(resolveFilePreviewRoute(path)).toEqual(expected);
    expect(isReadonlyBinaryPreviewPath(path)).toBe(true);
  });

  it.each([
    ["spec.docx", { kind: "file-viewer", group: "word" }],
    ["legacy.doc", { kind: "file-viewer", group: "word" }],
    ["sheet.xlsx", { kind: "file-viewer", group: "spreadsheet" }],
    ["deck.pptx", { kind: "file-viewer", group: "presentation" }],
    ["manual.pdf", { kind: "file-viewer", group: "pdf" }],
    ["invoice.ofd", { kind: "file-viewer", group: "ofd" }],
    ["report.pages", { kind: "file-viewer", group: "iwork" }],
    ["bundle.zip", { kind: "file-viewer", group: "archive" }],
    ["app.sqlite", { kind: "file-viewer", group: "data" }],
    ["inter.woff2", { kind: "file-viewer", group: "data" }],
    ["design.psd", { kind: "file-viewer", group: "data" }],
    ["book.epub", { kind: "file-viewer", group: "epub" }],
    ["help.chm", { kind: "file-viewer", group: "chm" }],
    ["mail.eml", { kind: "file-viewer", group: "email" }],
    ["ideas.xmind", { kind: "file-viewer", group: "mindmap" }],
    ["camera.heic", { kind: "file-viewer", group: "image" }],
  ] as const)("routes isolated binary preview %s", (path, expected) => {
    expect(resolveFilePreviewRoute(path)).toEqual(expected);
    expect(isReadonlyBinaryPreviewPath(path)).toBe(true);
  });

  it.each([
    "src/main.ts",
    "README.md",
    "Makefile",
    ".gitignore",
    // 明确舍弃的冷门重型格式不进入隔离预览
    "model.glb",
    "drawing.dwg",
    "paper.typ",
    "map.geojson",
    "doc.hwp",
    "legacy.wpd",
  ])("leaves %s out of file-preview routes", (path) => {
    expect(resolveFilePreviewRoute(path)).toBeNull();
    expect(isReadonlyBinaryPreviewPath(path)).toBe(false);
  });
});
