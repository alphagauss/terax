/**
 * 本脚本将 `@file-viewer` 隔离预览器及其全部离线 Worker/WASM 资源构建到 `public/file-viewer/`。
 *
 * 通过内容哈希戳跳过未变更时的重复构建，避免拖慢 `pnpm dev` 与 `pnpm build`，
 * 同时剔除重复的 `@fontsource-variable/noto-sans-sc` 字体包以控制安装包体积。
 */

import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const rootRequire = createRequire(join(root, "package.json"));
const outDir = join(root, "public/file-viewer");
const stampPath = join(outDir, ".stamp");
const force = process.argv.includes("--force");

/** 计算构建输入指纹，用于命中缓存时跳过 Vite 打包与静态资源复制。 */
async function computeInputStamp() {
  const hash = createHash("sha256");
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const fvDeps = Object.entries(pkg.dependencies ?? {})
    .filter(([name]) => name.startsWith("@file-viewer/"))
    .sort(([a], [b]) => a.localeCompare(b));
  hash.update(JSON.stringify(fvDeps));
  for (const rel of [
    "scripts/build-file-viewer.mjs",
    "patches/@file-viewer__renderer-spreadsheet@3.4.3.patch",
    "patches/styled-exceljs@0.21.7.patch",
    "src/file-viewer/viewer.ts",
    "src/file-viewer/viewerPolicies.ts",
    "src/modules/file-preview/fileViewerGroups.ts",
    "src/modules/file-preview/viewerTheme.ts",
  ]) {
    hash.update(rel);
    hash.update(await readFile(join(root, rel)));
  }
  return hash.digest("hex").slice(0, 16);
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function copyAsset(source, relativeDest) {
  const destination = join(outDir, relativeDest);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}

async function copyDirectory(source, relativeDest) {
  const destination = join(outDir, relativeDest);
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
}

const currentStamp = await computeInputStamp();
if (
  !force &&
  (await exists(stampPath)) &&
  (await exists(join(outDir, "frame.html")))
) {
  const savedStamp = (await readFile(stampPath, "utf8")).trim();
  if (savedStamp === currentStamp) {
    process.exit(0);
  }
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

// 隔离 iframe 子构建：不继承主应用的 React Compiler/Tailwind 插件，
// 并将重复的 noto-sans-sc 字体包重定向为空模块。
const emptyFontPlugin = {
  name: "strip-duplicate-cjk-font",
  resolveId(source) {
    if (
      source === "@fontsource-variable/noto-sans-sc" ||
      source.startsWith("@fontsource-variable/noto-sans-sc/")
    ) {
      return "\0empty-cjk-font";
    }
    return null;
  },
  load(id) {
    if (id === "\0empty-cjk-font") {
      return "export {};";
    }
    return null;
  },
};

// 采用「深浅外壳 + 纸张白底数据区」方案：强制电子表格 Canvas 网格保持白底黑字纸张渲染，
// 确保所有单元格填充色、自定义字色与富文本在深色主题下 100% 清晰可见，与 Word/PPT/PDF 一致。
const patchSpreadsheetThemePlugin = {
  name: "patch-spreadsheet-paper-canvas",
  transform(code, id) {
    const normalized = id.replaceAll("\\", "/");
    if (
      !normalized.endsWith("/renderer-spreadsheet/dist/spreadsheet/view.js")
    ) {
      return null;
    }
    const signature =
      "export const createTableConfig = ({ hostHeight, darkMode = false,";
    if (!code.includes(signature)) {
      throw new Error(
        "Failed to locate createTableConfig signature in renderer-spreadsheet/dist/spreadsheet/view.js",
      );
    }
    const patched = code
      .replace(
        signature,
        "export const createTableConfig = ({ hostHeight, darkMode: _ignoredDarkMode = false,",
      )
      .replace(
        "    const commentsByCell = new Map(",
        "    const darkMode = false;\n    const commentsByCell = new Map(",
      );
    return { code: patched, map: null };
  },
};

await build({
  configFile: false,
  root,
  base: "./",
  publicDir: false,
  logLevel: "warn",
  plugins: [emptyFontPlugin, patchSpreadsheetThemePlugin],
  worker: { format: "es" },
  build: {
    outDir,
    emptyOutDir: true,
    target:
      process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome120" : "es2022",
    chunkSizeWarningLimit: 3000,
    lib: {
      entry: {
        viewer: join(root, "src/file-viewer/viewer.ts"),
        // 从源码打包 Worker，主线程回退和 Worker 共用相同的工作簿解析补丁。
        "vendor/xlsx/sheet.worker": rootRequire.resolve(
          "@file-viewer/renderer-spreadsheet/worker/sheetjs/sheet.worker",
        ),
      },
      formats: ["es"],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
  },
});

// 1. Word / DOCX 离线 Worker
const wordRequire = createRequire(
  rootRequire.resolve("@file-viewer/renderer-word"),
);
const docxDist = dirname(wordRequire.resolve("@file-viewer/docx"));
await copyAsset(
  join(docxDist, "docx-preview.worker.js"),
  "vendor/docx/docx.worker.js",
);
await copyAsset(join(docxDist, "jszip.min.js"), "vendor/docx/jszip.min.js");

// 2. Presentation / PPTX 与旧版 PPT 离线 Worker
const presentationRequire = createRequire(
  rootRequire.resolve("@file-viewer/renderer-presentation"),
);
const pptxRendererRequire = createRequire(
  presentationRequire.resolve("@file-viewer/renderer-pptx"),
);
const pptxDist = dirname(pptxRendererRequire.resolve("@file-viewer/pptx"));
await copyAsset(
  join(pptxDist, "worker/pptx.worker.js"),
  "vendor/pptx/pptx.worker.js",
);
const pptRendererRequire = createRequire(
  presentationRequire.resolve("@file-viewer/renderer-ppt"),
);
const pptDist = dirname(pptRendererRequire.resolve("@file-viewer/ppt"));
await copyAsset(join(pptDist, "pptjs.worker.js"), "vendor/ppt/pptjs.worker.js");

// 4. PDF.js 离线 Worker、CMap、标准字体与 WASM
const pdfDist = dirname(rootRequire.resolve("@file-viewer/renderer-pdf"));
const pdfVendor = join(pdfDist, "vendor/pdfjs");
await copyAsset(
  join(pdfVendor, "legacy/build/pdf.worker.mjs"),
  "vendor/pdf/pdf.worker.mjs",
);
await copyDirectory(join(pdfVendor, "cmaps"), "vendor/pdf/cmaps");
await copyDirectory(
  join(pdfVendor, "standard_fonts"),
  "vendor/pdf/standard_fonts",
);
await copyDirectory(join(pdfVendor, "wasm"), "vendor/pdf/wasm");

// 5. Archive (libarchive.js) 离线 Worker 与 WASM
const archiveRequire = createRequire(
  rootRequire.resolve("@file-viewer/renderer-archive"),
);
const libarchiveDist = join(
  dirname(archiveRequire.resolve("libarchive.js/package.json")),
  "dist",
);
await copyAsset(
  join(libarchiveDist, "worker-bundle.js"),
  "vendor/libarchive/worker-bundle.js",
);
await copyAsset(
  join(libarchiveDist, "libarchive.wasm"),
  "vendor/libarchive/libarchive.wasm",
);

// 6. CHM 离线 Worker 与 WASM
const chmDist = dirname(rootRequire.resolve("@file-viewer/renderer-chm"));
await copyAsset(join(chmDist, "chm.worker.js"), "vendor/chm/chm.worker.js");
await copyAsset(join(chmDist, "chm_wasm.js"), "vendor/chm/chm_wasm.js");
await copyAsset(
  join(chmDist, "chm_wasm_bg.wasm"),
  "vendor/chm/chm_wasm_bg.wasm",
);

// 7. iWork 离线 Worker
const iworkDist = dirname(rootRequire.resolve("@file-viewer/renderer-iwork"));
await copyAsset(
  join(iworkDist, "iwork.worker.js"),
  "vendor/iwork/iwork.worker.js",
);

// 8. Data (SQLite sql-wasm) 离线 WASM
const dataRequire = createRequire(
  rootRequire.resolve("@file-viewer/renderer-data"),
);
const assetsDataDir = dirname(
  dataRequire.resolve("@file-viewer/assets-data/package.json"),
);
await copyAsset(
  join(assetsDataDir, "viewer/wasm/data/sql-wasm.wasm"),
  "wasm/data/sql-wasm.wasm",
);

// 9. 生成带严格离线 CSP 的隔离 iframe 页面（禁止外部联网请求）。
const frameCsp = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob: data:",
  "media-src 'self' data: blob:",
  "frame-src 'self' blob:",
].join("; ");

await writeFile(
  join(outDir, "frame.html"),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="${frameCsp}" />
    <style>
      html, body, #viewer {
        height: 100%;
        width: 100%;
        margin: 0;
        overflow: hidden;
        background: transparent;
      }
      #viewer::part(toolbar),
      #viewer::part(toolbar-group) {
        flex-wrap: wrap;
      }
    </style>
  </head>
  <body>
    <div id="viewer"></div>
    <script type="module" src="./viewer.js"></script>
  </body>
</html>
`,
  "utf8",
);

await writeFile(stampPath, `${currentStamp}\n`, "utf8");
process.stdout.write(`File viewer assets built (${currentStamp})\n`);
