/**
 * 本文件提供带内容哈希磁盘缓存与生产多核 Worker 池的 React Compiler Vite 插件。
 *
 * 边界说明：
 * - 仅作用于客户端环境，通过两段式 Rolldown 原生过滤器把纯业务 `.ts` 挡在 Rust 侧；
 * - 生产构建未开启 `build.sourcemap` 时关闭 Babel sourcemap 生成，并按需扩容 Worker 池；
 * - 开发与测试模式在主线程按需执行，共享同一套内容缓存，避免常驻后台线程。
 */

import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

const CACHE_SCHEMA_VERSION = 1;
const EXCLUDE_FILTERS = [/[/\\]node_modules[/\\]/, /^\0/];
const JSX_INCLUDE_FILTERS = [/\.[jt]sx(?:$|\?)/];
const TS_INCLUDE_FILTERS = [/\.[cm]?[jt]s(?:$|\?)/];
// 仅放行可能定义自定义 Hook、组件高阶包装或显式指令的 `.ts`/`.js` 文件。
const TS_HOOK_CODE_FILTER =
  /\b(?:function\s+use[A-Z]|(?:const|let|var)\s+use[A-Z]\w*\b|forwardRef|memo|createElement)\b|['"]use memo['"]/;
const ANNOTATION_CODE_FILTER = /['"]use memo['"]/;

const WORKER_URL = new URL("./react-compiler-worker.mjs", import.meta.url);
const require = createRequire(import.meta.url);

function readPackageVersion(pkgName) {
  try {
    return String(require(`${pkgName}/package.json`).version ?? "unknown");
  } catch {
    return "unknown";
  }
}

let localCompilerPromise = null;

function loadLocalCompiler() {
  localCompilerPromise ??= import("./react-compiler-worker.mjs").then(
    (mod) => mod.compileSource,
  );
  return localCompilerPromise;
}

/**
 * 按需扩容的 Worker 线程池，仅在生产构建出现缓存未命中时启动，并在 `buildEnd` 彻底回收。
 */
class CompilerWorkerPool {
  constructor(maxWorkers) {
    this.maxWorkers = maxWorkers;
    this.workers = [];
    this.idleWorkers = [];
    this.queue = [];
    this.nextTaskId = 1;
    this.disposed = false;
  }

  /**
   * 冷构建时在 `buildStart` 提前预热 Worker，让 Rolldown 扫描入口期间与 Babel 模块加载重叠。
   */
  warmUp(count = this.maxWorkers) {
    if (this.disposed) return;
    const target = Math.min(count, this.maxWorkers);
    while (this.workers.length < target) {
      const entry = this.spawnWorker();
      entry.worker.unref();
      this.idleWorkers.push(entry);
    }
  }

  run(payload) {
    if (this.disposed) {
      return loadLocalCompiler().then((compile) => compile(payload));
    }
    return new Promise((resolve, reject) => {
      const task = {
        id: this.nextTaskId++,
        payload,
        resolve,
        reject,
      };
      this.queue.push(task);
      this.dispatch();
    });
  }

  dispatch() {
    while (this.queue.length > 0) {
      let entry = this.idleWorkers.pop();
      if (!entry) {
        if (this.workers.length < this.maxWorkers) {
          entry = this.spawnWorker();
        } else {
          return;
        }
      }
      const task = this.queue.shift();
      entry.currentTask = task;
      entry.worker.ref();
      entry.worker.postMessage({ id: task.id, payload: task.payload });
    }
  }

  spawnWorker() {
    const worker = new Worker(WORKER_URL, { execArgv: [] });
    const entry = { worker, currentTask: null };
    this.workers.push(entry);

    worker.on("message", (message) => {
      const task = entry.currentTask;
      entry.currentTask = null;
      if (task && task.id === message.id) {
        if (message.ok) {
          task.resolve(message.output);
        } else {
          task.reject(message.error);
        }
      }
      if (!this.disposed) {
        worker.unref();
        this.idleWorkers.push(entry);
        this.dispatch();
      }
    });

    const handleFailure = (error) => {
      this.removeWorker(entry);
      const task = entry.currentTask;
      entry.currentTask = null;
      if (task) {
        task.reject(error);
      }
      if (!this.disposed) {
        this.dispatch();
      }
    };

    worker.on("error", handleFailure);
    worker.on("exit", (code) => {
      if (!this.disposed && entry.currentTask) {
        handleFailure(
          new Error(`React Compiler worker exited unexpectedly (code ${code})`),
        );
      } else {
        this.removeWorker(entry);
      }
    });

    return entry;
  }

  removeWorker(entry) {
    const idx = this.workers.indexOf(entry);
    if (idx !== -1) this.workers.splice(idx, 1);
    const idleIdx = this.idleWorkers.indexOf(entry);
    if (idleIdx !== -1) this.idleWorkers.splice(idleIdx, 1);
  }

  async close() {
    this.disposed = true;
    const closedError = new Error("React Compiler worker pool closed");
    const pending = this.queue.splice(0, this.queue.length);
    for (const task of pending) {
      task.reject(closedError);
    }
    const workers = this.workers.splice(0, this.workers.length);
    this.idleWorkers.length = 0;
    for (const entry of workers) {
      const task = entry.currentTask;
      entry.currentTask = null;
      if (task) task.reject(closedError);
    }
    await Promise.all(workers.map((entry) => entry.worker.terminate()));
  }
}

/**
 * 创建带内容缓存与多核并行能力的 React Compiler Vite 插件组。
 * 返回两个插件：一个匹配 `.tsx`/`.jsx`，另一个在 Rust 侧按特征过滤 `.ts`/`.js`。
 */
export function reactCompiler(options = {}) {
  const compilerOptions = { target: "19", ...options };
  const runtime =
    compilerOptions.target === "17" || compilerOptions.target === "18"
      ? "react-compiler-runtime"
      : "react/compiler-runtime";
  const cacheEnabled = process.env.TERAX_REACT_COMPILER_CACHE !== "0";
  const versionFingerprint = JSON.stringify({
    schema: CACHE_SCHEMA_VERSION,
    babel: readPackageVersion("@babel/core"),
    compiler: readPackageVersion("babel-plugin-react-compiler"),
    options: compilerOptions,
  });

  let root = process.cwd();
  let cacheDir = path.join(
    root,
    "node_modules",
    ".cache",
    "terax",
    "react-compiler",
  );
  let cacheDirPromise = null;
  let isBuild = false;
  let emitSourceMap = true;
  let pool = null;
  let writeSeq = 0;
  const cpuCount = os.availableParallelism?.() ?? os.cpus().length;
  // 实测 4 个 Worker 在冷启动开销与多核吞吐之间最优，过多会加剧 Babel 模块加载与 JIT 竞争。
  const maxWorkers = Math.max(1, Math.min(cpuCount - 1, 4));
  const useWorkerPool = () => isBuild && !process.env.VITEST && maxWorkers > 1;

  function ensurePool() {
    pool ??= new CompilerWorkerPool(maxWorkers);
    return pool;
  }

  async function closePool() {
    if (!pool) return;
    const current = pool;
    pool = null;
    await current.close();
  }

  function buildCacheKey(cleanId, code, sourceMap) {
    const relPath = path.relative(root, cleanId).replaceAll("\\", "/");
    return createHash("sha256")
      .update(versionFingerprint)
      .update("\0")
      .update(sourceMap ? "1" : "0")
      .update("\0")
      .update(relPath)
      .update("\0")
      .update(code)
      .digest("hex");
  }

  async function readCache(key) {
    if (!cacheEnabled) return null;
    try {
      const raw = await readFile(path.join(cacheDir, `${key}.json`), "utf8");
      const parsed = JSON.parse(raw);
      if (
        typeof parsed?.changed !== "boolean" ||
        (parsed.changed && typeof parsed.code !== "string")
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async function writeCache(key, value) {
    if (!cacheEnabled) return;
    const target = path.join(cacheDir, `${key}.json`);
    const temp = `${target}.${process.pid}.${++writeSeq}.tmp`;
    try {
      cacheDirPromise ??= mkdir(cacheDir, { recursive: true }).catch((err) => {
        cacheDirPromise = null;
        throw err;
      });
      await cacheDirPromise;
      await writeFile(temp, JSON.stringify(value), "utf8");
      await rename(temp, target);
    } catch {
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }

  async function transformModule(ctx, code, id) {
    const cleanId = id.split("?", 1)[0];
    const sourceMap = emitSourceMap;
    const cacheKey = buildCacheKey(cleanId, code, sourceMap);

    let output = await readCache(cacheKey);
    if (!output) {
      const payload = {
        code,
        filename: cleanId,
        sourceMap,
        compilerOptions,
      };
      try {
        output = useWorkerPool()
          ? await ensurePool().run(payload)
          : (await loadLocalCompiler())(payload);
      } catch (err) {
        ctx.error({
          message: `[ReactCompiler] ${err?.message ?? String(err)}`,
          loc: err?.loc,
          pos: err?.pos,
          pluginCode:
            err?.code || err?.reasonCode
              ? `${err.code ?? ""}:${err.reasonCode ?? ""}`
              : undefined,
        });
      }
      await writeCache(cacheKey, output);
    }

    if (!output?.changed) {
      return null;
    }

    return {
      code: output.code,
      map: output.map ?? { mappings: "" },
    };
  }

  const isAnnotationMode = compilerOptions.compilationMode === "annotation";

  return [
    {
      name: "terax:react-compiler-jsx",
      enforce: "pre",
      config() {
        return {
          optimizeDeps: {
            include: [runtime],
          },
        };
      },
      configResolved(config) {
        root = config.root;
        cacheDir = path.join(
          root,
          "node_modules",
          ".cache",
          "terax",
          "react-compiler",
        );
        cacheDirPromise = null;
        isBuild = config.command === "build";
        emitSourceMap = !isBuild || Boolean(config.build.sourcemap);
      },
      applyToEnvironment(environment) {
        return environment.config.consumer === "client";
      },
      async buildStart() {
        if (!useWorkerPool()) return;
        // 仅在无缓存的冷构建时预热 Worker；热构建直接命中磁盘缓存，避免无谓拉起线程。
        if (!cacheEnabled) {
          ensurePool().warmUp();
          return;
        }
        try {
          const entries = await readdir(cacheDir);
          if (entries.length === 0) {
            ensurePool().warmUp();
          }
        } catch {
          ensurePool().warmUp();
        }
      },
      async buildEnd() {
        await closePool();
      },
      transform: {
        filter: {
          id: {
            include: JSX_INCLUDE_FILTERS,
            exclude: EXCLUDE_FILTERS,
          },
          ...(isAnnotationMode ? { code: ANNOTATION_CODE_FILTER } : {}),
        },
        handler(code, id) {
          return transformModule(this, code, id);
        },
      },
    },
    {
      name: "terax:react-compiler-hooks",
      enforce: "pre",
      applyToEnvironment(environment) {
        return environment.config.consumer === "client";
      },
      transform: {
        filter: {
          id: {
            include: TS_INCLUDE_FILTERS,
            exclude: EXCLUDE_FILTERS,
          },
          code: isAnnotationMode ? ANNOTATION_CODE_FILTER : TS_HOOK_CODE_FILTER,
        },
        handler(code, id) {
          return transformModule(this, code, id);
        },
      },
    },
  ];
}
