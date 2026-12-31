/**
 * 本文件实现虚拟滚动、可中止分片展开的 JSON / JSONC 树形预览组件。
 *
 * 1. 使用 `@tanstack/react-virtual` 仅渲染视口可见行，数十万节点展开也能流畅滚动；
 * 2. 解析、全部展开与大节点切换采用协作式时间分片并通过 `useCancellableTask` 托管，
 *    不阻塞其他标签与窗口交互，超时后自动显示「中止」按钮，关闭标签页立即取消；
 * 3. 语法着色直接复用 Terax 主题的 `--tok-*` 变量，贴合深浅现代与自定义主题。
 */

import { Button } from "@/components/controls/button";
import { TabTaskOverlay } from "@/components/controls/TabTaskOverlay";
import { Hint } from "@/components/controls/tooltip";
import { writeClipboardText } from "@/lib/clipboard";
import { useCancellableTask, yieldToMain } from "@/lib/useCancellableTask";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

type ParseOutcome =
  | { ok: true; value: JsonValue }
  | { ok: false; message: string };

type FlatJsonRow = {
  id: string;
  path: string;
  label?: string;
  depth: number;
  kind: "primitive" | "open" | "close";
  value: JsonValue;
  isArray?: boolean;
  childCount?: number;
  expanded?: boolean;
};

type FlattenMode =
  | { kind: "default-depth"; maxDepth: number }
  | { kind: "expand-all" }
  | { kind: "paths"; expanded: ReadonlySet<string> };

const TIME_SLICE_MS = 10;
const CHECK_INTERVAL = 256;
const ROW_HEIGHT_PX = 24;

/** 在不破坏字符串字面量的前提下移除 JSONC 注释与尾逗号。 */
function stripJsoncCommentsAndTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) {
        if (input[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  let cleaned = "";
  inString = false;
  escaped = false;
  for (let idx = 0; idx < out.length; idx += 1) {
    const ch = out[idx];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let lookahead = idx + 1;
      while (lookahead < out.length && /\s/.test(out[lookahead] ?? "")) {
        lookahead += 1;
      }
      if (out[lookahead] === "}" || out[lookahead] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }

  return cleaned;
}

/** 解析 JSON 或 JSONC 文本，供树形预览和单测共用。 */
export function parseJsonDocument(
  content: string,
  allowComments: boolean,
): ParseOutcome {
  try {
    const source = allowComments
      ? stripJsoncCommentsAndTrailingCommas(content)
      : content;
    const value = JSON.parse(source) as JsonValue;
    return { ok: true, value };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

type StackFrame =
  | {
      kind: "node";
      value: JsonValue;
      path: string;
      label?: string;
      depth: number;
    }
  | {
      kind: "close";
      path: string;
      depth: number;
      isArray: boolean;
    };

/**
 * 以迭代栈 + 时间分片协作式拍平可见 JSON 树行，支持随时通过 AbortSignal 中止。
 */
export async function flattenJsonTreeAsync(
  rootValue: JsonValue,
  mode: FlattenMode,
  signal?: AbortSignal,
  onProgress?: (rowCount: number) => void,
): Promise<{ rows: FlatJsonRow[]; expanded: Set<string> }> {
  const rows: FlatJsonRow[] = [];
  const expanded =
    mode.kind === "paths" ? new Set(mode.expanded) : new Set<string>();

  const stack: StackFrame[] = [
    { kind: "node", value: rootValue, path: "$", depth: 0 },
  ];

  let processed = 0;
  let sliceStart = performance.now();

  while (stack.length > 0) {
    if ((processed & (CHECK_INTERVAL - 1)) === 0) {
      if (signal?.aborted) {
        await yieldToMain(signal);
      }
      if (performance.now() - sliceStart >= TIME_SLICE_MS) {
        onProgress?.(rows.length);
        await yieldToMain(signal);
        sliceStart = performance.now();
      }
    }
    processed += 1;

    const frame = stack.pop();
    if (!frame) break;

    if (frame.kind === "close") {
      rows.push({
        id: `${frame.path}:close`,
        path: frame.path,
        depth: frame.depth,
        kind: "close",
        value: null,
        isArray: frame.isArray,
      });
      continue;
    }

    const { value, path, label, depth } = frame;
    const isArray = Array.isArray(value);
    const isObject = value !== null && typeof value === "object" && !isArray;

    if (!isArray && !isObject) {
      rows.push({
        id: path,
        path,
        label,
        depth,
        kind: "primitive",
        value,
      });
      continue;
    }

    const childCount = isArray ? value.length : Object.keys(value).length;
    const isOpen =
      mode.kind === "expand-all"
        ? true
        : mode.kind === "default-depth"
          ? depth < mode.maxDepth
          : expanded.has(path);

    if (isOpen) {
      expanded.add(path);
    }

    rows.push({
      id: `${path}:open`,
      path,
      label,
      depth,
      kind: "open",
      value,
      isArray,
      childCount,
      expanded: isOpen,
    });

    if (!isOpen) continue;

    stack.push({ kind: "close", path, depth, isArray });
    if (isArray) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({
          kind: "node",
          value: value[i] ?? null,
          path: `${path}[${i}]`,
          label: `[${i}]`,
          depth: depth + 1,
        });
      }
    } else {
      const entries = Object.entries(value);
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i];
        if (!entry) continue;
        const [key, child] = entry;
        stack.push({
          kind: "node",
          value: child,
          path: `${path}.${key}`,
          label: key,
          depth: depth + 1,
        });
      }
    }
  }

  return { rows, expanded };
}

function primitiveStyle(value: JsonValue): {
  display: string;
  colorVar: string;
  italic?: boolean;
} {
  if (value === null) {
    return {
      display: "null",
      colorVar: "var(--tok-keyword, var(--muted-foreground))",
      italic: true,
    };
  }
  if (typeof value === "boolean") {
    return {
      display: String(value),
      colorVar: "var(--tok-bool, var(--primary))",
    };
  }
  if (typeof value === "number") {
    return {
      display: String(value),
      colorVar: "var(--tok-number, var(--info))",
    };
  }
  return {
    display: JSON.stringify(value),
    colorVar: "var(--tok-string, var(--success))",
  };
}

type Props = {
  content: string;
  allowComments: boolean;
  onLockedEditAttempt?: () => void;
};

/** 虚拟滚动且支持异步中止的 JSON / JSONC 树形只读预览面板。 */
export function JsonPreview({
  content,
  allowComments,
  onLockedEditAttempt,
}: Props) {
  const { t } = useTranslation("filePreview");
  const task = useCancellableTask();
  const scrollRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(
    () => parseJsonDocument(content, allowComments),
    [allowComments, content],
  );

  const [rows, setRows] = useState<FlatJsonRow[]>([]);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(
    () => new Set(),
  );
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const taskRef = useRef(task);
  taskRef.current = task;

  const rebuildTree = useCallback(
    async (
      rootValue: JsonValue,
      mode: FlattenMode,
      label: string,
      cancelDelayMs = 1200,
    ) => {
      const result = await taskRef.current.run(
        ({ signal, reportProgress }) =>
          flattenJsonTreeAsync(rootValue, mode, signal, (count) => {
            reportProgress(
              t("json.processingRows", { count: count.toLocaleString() }),
            );
          }),
        { label, cancelDelayMs },
      );
      if (result.status === "completed") {
        setRows(result.value.rows);
        setExpandedPaths(result.value.expanded);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!parsed.ok) {
      taskRef.current.cancel();
      setRows([]);
      setExpandedPaths(new Set());
      return;
    }
    void rebuildTree(
      parsed.value,
      { kind: "default-depth", maxDepth: 2 },
      t("json.loadingTree"),
    );
  }, [parsed, rebuildTree, t]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_PX,
    overscan: 24,
  });

  const handleToggleNode = useCallback(
    (path: string) => {
      if (!parsed.ok || task.running) return;
      const next = new Set(expandedPaths);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      void rebuildTree(
        parsed.value,
        { kind: "paths", expanded: next },
        t("json.updatingTree"),
      );
    },
    [expandedPaths, parsed, rebuildTree, t, task.running],
  );

  const handleExpandAll = useCallback(() => {
    if (!parsed.ok) return;
    void rebuildTree(
      parsed.value,
      { kind: "expand-all" },
      t("json.expandingAll"),
      1000,
    );
  }, [parsed, rebuildTree, t]);

  const handleCollapseAll = useCallback(() => {
    if (!parsed.ok) return;
    void rebuildTree(
      parsed.value,
      { kind: "paths", expanded: new Set() },
      t("json.updatingTree"),
    );
  }, [parsed, rebuildTree, t]);

  const handleCopyValue = useCallback((nodePath: string, value: JsonValue) => {
    const serialized =
      typeof value === "string" ? value : JSON.stringify(value, null, 2);
    void writeClipboardText(serialized).then(() => {
      setCopiedPath(nodePath);
      window.setTimeout(() => {
        setCopiedPath((current) => (current === nodePath ? null : current));
      }, 1500);
    });
  }, []);

  if (!parsed.ok) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-sm font-medium text-foreground">
          {t("json.invalidTitle")}
        </p>
        <p className="max-w-lg break-words font-mono text-xs text-destructive">
          {parsed.message}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("switchToSourceHint")}
        </p>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div className="flex items-center gap-2 border-b border-border bg-card/60 px-4 py-2 pr-24">
        <span className="text-xs font-medium text-foreground/80">
          {t("json.title")}
        </span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {t("json.visibleRows", { count: rows.length.toLocaleString() })}
        </span>
        <div className="ml-2 flex items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={task.running}
            onClick={handleExpandAll}
          >
            {t("json.expandAll")}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={task.running}
            onClick={handleCollapseAll}
          >
            {t("json.collapseAll")}
          </Button>
        </div>
      </div>

      <TabTaskOverlay
        visible={task.running}
        badge="JSON"
        kicker={t("json.title")}
        label={task.label}
        progress={task.progress}
        canCancel={task.canCancel}
        onCancel={task.cancel}
      />

      {/* biome-ignore lint/a11y/useKeyWithClickEvents: 只读预览区点击仅用于触发锁定开关扫光提醒 */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 非可操作控件，仅响应只读区误点反馈 */}
      <div
        ref={scrollRef}
        className="app-scrollbar min-h-0 flex-1 overflow-auto p-3 font-mono text-[12.5px] leading-6"
        onClick={(event) => {
          if (event.button !== 0 || event.detail !== 1) return;
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed) return;
          onLockedEditAttempt?.();
        }}
      >
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index];
            if (!row) return null;
            const indentPx = row.depth * 16;

            if (row.kind === "close") {
              return (
                <div
                  key={row.id}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${ROW_HEIGHT_PX}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                    paddingLeft: `${indentPx + 18}px`,
                  }}
                  className="flex items-center text-muted-foreground"
                >
                  {row.isArray ? "]" : "}"}
                </div>
              );
            }

            if (row.kind === "primitive") {
              const styled = primitiveStyle(row.value);
              return (
                <div
                  key={row.id}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${ROW_HEIGHT_PX}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                    paddingLeft: `${indentPx + 6}px`,
                  }}
                  className="group flex items-center gap-1.5 rounded-sm pr-2 hover:bg-interactive-hover"
                >
                  <span
                    className="inline-block w-3 shrink-0"
                    aria-hidden="true"
                  />
                  {row.label !== undefined && (
                    <span
                      className="shrink-0"
                      style={{
                        color: "var(--tok-property, var(--foreground))",
                      }}
                    >
                      {row.label}
                      <span className="text-muted-foreground">:</span>
                    </span>
                  )}
                  <Hint content={styled.display}>
                    <span
                      className={`min-w-0 truncate ${styled.italic ? "italic" : ""}`}
                      style={{ color: styled.colorVar }}
                    >
                      {styled.display}
                    </span>
                  </Hint>
                  <Hint content={t("json.copyValue")}>
                    <button
                      type="button"
                      className="ml-auto shrink-0 rounded-sm p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                      aria-label={t("json.copyValue")}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleCopyValue(row.path, row.value);
                      }}
                    >
                      <HugeiconsIcon
                        icon={copiedPath === row.path ? Tick02Icon : Copy01Icon}
                        size={12}
                      />
                    </button>
                  </Hint>
                </div>
              );
            }

            const openBracket = row.isArray ? "[" : "{";
            const closeBracket = row.isArray ? "]" : "}";
            const summary = row.isArray
              ? t("json.arraySummary", { count: row.childCount ?? 0 })
              : t("json.objectSummary", { count: row.childCount ?? 0 });

            return (
              <div
                key={row.id}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: `${ROW_HEIGHT_PX}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                  paddingLeft: `${indentPx + 6}px`,
                }}
                className="group flex items-center gap-1.5 rounded-sm pr-2 hover:bg-interactive-hover"
              >
                <button
                  type="button"
                  className="inline-flex h-4 w-3 shrink-0 items-center justify-center text-[10px] text-muted-foreground hover:text-foreground"
                  aria-expanded={row.expanded}
                  aria-label={
                    row.expanded ? t("json.collapseNode") : t("json.expandNode")
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    handleToggleNode(row.path);
                  }}
                >
                  {row.expanded ? "▾" : "▸"}
                </button>
                {row.label !== undefined && (
                  <button
                    type="button"
                    className="shrink-0 text-left hover:underline"
                    style={{
                      color: "var(--tok-property, var(--foreground))",
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      handleToggleNode(row.path);
                    }}
                  >
                    {row.label}
                    <span className="text-muted-foreground">:</span>
                  </button>
                )}
                <button
                  type="button"
                  className="truncate text-left text-muted-foreground hover:text-foreground"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleToggleNode(row.path);
                  }}
                >
                  {row.expanded
                    ? openBracket
                    : `${openBracket} ${summary} ${closeBracket}`}
                </button>
                {row.expanded && (
                  <span className="shrink-0 text-[11px] text-muted-foreground/75">
                    {summary}
                  </span>
                )}
                <Hint content={t("json.copyValue")}>
                  <button
                    type="button"
                    className="ml-auto shrink-0 rounded-sm p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label={t("json.copyValue")}
                    onClick={(event) => {
                      event.stopPropagation();
                      handleCopyValue(row.path, row.value);
                    }}
                  >
                    <HugeiconsIcon
                      icon={copiedPath === row.path ? Tick02Icon : Copy01Icon}
                      size={12}
                    />
                  </button>
                </Hint>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
