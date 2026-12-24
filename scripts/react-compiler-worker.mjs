/**
 * 本文件封装 React Compiler 的单文件 Babel 编译逻辑，并同时作为 Worker 线程入口。
 *
 * 主线程（开发与测试模式）可直接导入 `compileSource` 复用，生产构建则通过
 * `worker_threads` 并发调度以释放多核编译吞吐。
 */

import { isMainThread, parentPort } from "node:worker_threads";
import * as babel from "@babel/core";
import reactCompilerPlugin from "babel-plugin-react-compiler";

const REACT_COMPILER_PLUGIN =
  typeof reactCompilerPlugin === "function"
    ? reactCompilerPlugin
    : reactCompilerPlugin.default;

/**
 * 按扩展名推断 Babel 解析插件，保持与原 `@rolldown/plugin-babel` 一致的语法支持。
 */
function resolveParserPlugins(cleanFilename) {
  if (cleanFilename.endsWith(".tsx")) return ["typescript", "jsx"];
  if (cleanFilename.endsWith(".jsx")) return ["jsx"];
  if (/\.[cm]?ts$/.test(cleanFilename)) return ["typescript"];
  return [];
}

/**
 * 使用 `babel-plugin-react-compiler` 转换单个源码文件。
 * 若编译器未触发任何 `CompileSuccess`，返回 `{ changed: false }` 以便调用方跳过改写。
 */
export function compileSource({ code, filename, sourceMap, compilerOptions }) {
  const cleanFilename = filename.split("?", 1)[0];
  let compiled = false;

  const result = babel.transformSync(code, {
    filename: cleanFilename,
    babelrc: false,
    configFile: false,
    sourceMaps: Boolean(sourceMap),
    parserOpts: {
      sourceType: "module",
      allowAwaitOutsideFunction: true,
      plugins: resolveParserPlugins(cleanFilename),
    },
    plugins: [
      [
        REACT_COMPILER_PLUGIN,
        {
          ...compilerOptions,
          logger: {
            logEvent(_filename, event) {
              if (event.kind === "CompileSuccess") {
                compiled = true;
              }
            },
          },
        },
      ],
    ],
  });

  if (!compiled || !result?.code) {
    return { changed: false };
  }

  return {
    changed: true,
    code: result.code,
    map: sourceMap ? (result.map ?? null) : null,
  };
}

if (!isMainThread && parentPort) {
  parentPort.on("message", (task) => {
    try {
      const output = compileSource(task.payload);
      parentPort.postMessage({ id: task.id, ok: true, output });
    } catch (error) {
      parentPort.postMessage({
        id: task.id,
        ok: false,
        error: {
          message: error?.message ?? String(error),
          loc: error?.loc,
          pos: error?.pos,
          code: error?.code,
          reasonCode: error?.reasonCode,
        },
      });
    }
  });
}
