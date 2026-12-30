/**
 * 本文件实现轻量交互式 JSON / JSONC 树形预览组件。
 *
 * 支持剥离 JSONC 注释与尾逗号、按层折叠展开以及复制路径/节点值，
 * 不引入额外第三方依赖，配色直接跟随 Terax 主题语义令牌。
 */

import { Button } from "@/components/controls/button";
import { Hint } from "@/components/controls/tooltip";
import { writeClipboardText } from "@/lib/clipboard";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMemo, useState } from "react";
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

/** 在不破坏字符串字面量的前提下移除 JSONC 注释与尾逗号。 */
export function stripJsoncCommentsAndTrailingCommas(input: string): string {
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

    // 单行注释：保留换行符以维持报错行号近似。
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // 块注释：保留内部换行符。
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

  // 移除数组与对象闭合符号前的尾逗号（跳过字符串）。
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

type NodeProps = {
  label?: string;
  value: JsonValue;
  path: string;
  depth: number;
  expandGeneration: number;
  expandDefault: boolean;
  copiedPath: string | null;
  onCopy: (path: string, text: string) => void;
};

function JsonTreeNode({
  label,
  value,
  path,
  depth,
  expandGeneration,
  expandDefault,
  copiedPath,
  onCopy,
}: NodeProps) {
  const { t } = useTranslation("filePreview");
  const isArray = Array.isArray(value);
  const isObject = value !== null && typeof value === "object" && !isArray;
  const isContainer = isArray || isObject;

  const [override, setOverride] = useState<{
    generation: number;
    open: boolean;
  } | null>(null);
  const open =
    override?.generation === expandGeneration
      ? override.open
      : expandDefault || depth < 2;

  const entries = useMemo(() => {
    if (isArray) {
      return value.map((item, index) => [String(index), item] as const);
    }
    if (isObject) {
      return Object.entries(value);
    }
    return [];
  }, [isArray, isObject, value]);

  const toggle = () => {
    setOverride({ generation: expandGeneration, open: !open });
  };

  const handleCopyValue = () => {
    const serialized =
      typeof value === "string" ? value : JSON.stringify(value, null, 2);
    onCopy(path, serialized);
  };

  if (!isContainer) {
    let valueClass = "text-foreground";
    let display = String(value);
    if (value === null) {
      valueClass = "text-muted-foreground italic";
      display = "null";
    } else if (typeof value === "boolean") {
      valueClass = "text-amber-600 dark:text-amber-400";
    } else if (typeof value === "number") {
      valueClass = "text-blue-600 dark:text-blue-400";
    } else if (typeof value === "string") {
      valueClass = "text-emerald-600 dark:text-emerald-400";
      display = JSON.stringify(value);
    }

    return (
      <div className="group flex items-start gap-1.5 rounded-sm px-1.5 py-0.5 hover:bg-muted/50">
        <span className="inline-block w-3 shrink-0" aria-hidden="true" />
        {label !== undefined && (
          <span className="shrink-0 text-foreground/80">
            {label}
            <span className="text-muted-foreground">:</span>
          </span>
        )}
        <span className={`min-w-0 break-all ${valueClass}`}>{display}</span>
        <Hint content={t("json.copyValue")}>
          <button
            type="button"
            className="ml-auto shrink-0 rounded-sm p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
            aria-label={t("json.copyValue")}
            onClick={(event) => {
              event.stopPropagation();
              handleCopyValue();
            }}
          >
            <HugeiconsIcon
              icon={copiedPath === path ? Tick02Icon : Copy01Icon}
              size={12}
            />
          </button>
        </Hint>
      </div>
    );
  }

  const openBracket = isArray ? "[" : "{";
  const closeBracket = isArray ? "]" : "}";
  const summary = isArray
    ? t("json.arraySummary", { count: entries.length })
    : t("json.objectSummary", { count: entries.length });

  return (
    <div>
      <div className="group flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 hover:bg-muted/50">
        <button
          type="button"
          className="inline-flex h-4 w-3 shrink-0 items-center justify-center text-[10px] text-muted-foreground hover:text-foreground"
          aria-expanded={open}
          aria-label={open ? t("json.collapseNode") : t("json.expandNode")}
          onClick={(event) => {
            event.stopPropagation();
            toggle();
          }}
        >
          {open ? "▾" : "▸"}
        </button>
        {label !== undefined && (
          <button
            type="button"
            className="shrink-0 text-left text-foreground/85 hover:underline"
            onClick={(event) => {
              event.stopPropagation();
              toggle();
            }}
          >
            {label}
            <span className="text-muted-foreground">:</span>
          </button>
        )}
        <button
          type="button"
          className="text-left text-muted-foreground hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            toggle();
          }}
        >
          {open ? openBracket : `${openBracket} ${summary} ${closeBracket}`}
        </button>
        {open && (
          <span className="text-[11px] text-muted-foreground/70">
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
              handleCopyValue();
            }}
          >
            <HugeiconsIcon
              icon={copiedPath === path ? Tick02Icon : Copy01Icon}
              size={12}
            />
          </button>
        </Hint>
      </div>

      {open && (
        <div className="ml-3 border-l border-border/60 pl-2">
          {entries.map(([key, child]) => (
            <JsonTreeNode
              key={key}
              label={isArray ? `[${key}]` : key}
              value={child}
              path={isArray ? `${path}[${key}]` : `${path}.${key}`}
              depth={depth + 1}
              expandGeneration={expandGeneration}
              expandDefault={expandDefault}
              copiedPath={copiedPath}
              onCopy={onCopy}
            />
          ))}
          <div className="px-1.5 py-0.5 text-muted-foreground">
            {closeBracket}
          </div>
        </div>
      )}
    </div>
  );
}

type Props = {
  content: string;
  allowComments: boolean;
  onLockedEditAttempt?: () => void;
};

/** JSON / JSONC 树形只读预览面板。 */
export function JsonPreview({
  content,
  allowComments,
  onLockedEditAttempt,
}: Props) {
  const { t } = useTranslation("filePreview");
  const parsed = useMemo(
    () => parseJsonDocument(content, allowComments),
    [allowComments, content],
  );
  const [expandState, setExpandState] = useState({
    generation: 0,
    expandAll: false,
  });
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const handleCopy = (nodePath: string, text: string) => {
    void writeClipboardText(text).then(() => {
      setCopiedPath(nodePath);
      window.setTimeout(() => {
        setCopiedPath((current) => (current === nodePath ? null : current));
      }, 1500);
    });
  };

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
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex items-center gap-2 border-b border-border/60 px-4 py-2 pr-24">
        <span className="text-xs font-medium text-muted-foreground">
          {t("json.title")}
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() =>
            setExpandState((current) => ({
              generation: current.generation + 1,
              expandAll: true,
            }))
          }
        >
          {t("json.expandAll")}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() =>
            setExpandState((current) => ({
              generation: current.generation + 1,
              expandAll: false,
            }))
          }
        >
          {t("json.collapseAll")}
        </Button>
      </div>

      {/* biome-ignore lint/a11y/useKeyWithClickEvents: 只读预览区点击仅用于触发锁定开关扫光提醒 */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 非可操作控件，仅响应只读区误点反馈 */}
      <div
        className="app-scrollbar min-h-0 flex-1 overflow-auto p-4 font-mono text-[12.5px] leading-5"
        onClick={(event) => {
          if (event.button !== 0 || event.detail !== 1) return;
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed) return;
          onLockedEditAttempt?.();
        }}
      >
        <JsonTreeNode
          value={parsed.value}
          path="$"
          depth={0}
          expandGeneration={expandState.generation}
          expandDefault={expandState.expandAll}
          copiedPath={copiedPath}
          onCopy={handleCopy}
        />
      </div>
    </div>
  );
}
