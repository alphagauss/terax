/**
 * 本文件实现文件资源管理器的搜索结果视图。
 * 负责结果分组、打开操作和与文件树一致的上下文菜单。
 */

import {
  useViewActive,
  useViewCommand,
  useViewState,
  useViewScroll,
} from "@/modules/view-state";
import { Hint } from "@/components/controls/tooltip";
import { FileActionItems } from "@/modules/file-actions/FileActionItems";
import { Input } from "@/components/controls/input";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/menu/context-menu";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { currentWorkspaceEnv } from "@/modules/workspace";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { fileIconUrl } from "@/modules/explorer/lib/iconResolver";
import { inlineCloseIconButtonClassName } from "@/components/controls/close-button";
import { cn } from "@/lib/utils";

type SearchHit = {
  path: string;
  rel: string;
  name: string;
  is_dir: boolean;
};

type SearchResult = {
  hits: SearchHit[];
  truncated: boolean;
};

const MIN_QUERY_LEN = 2;
const DEBOUNCE_MS = 300;

type Props = {
  rootPath: string;
  onOpenFile: (path: string) => void;
  open: boolean;
  onRequestClose: () => void;
  onActiveChange?: (active: boolean) => void;
  onRevealInTerminal?: (path: string) => void;
  onAttachToAgent?: (path: string) => void;
};

export type ExplorerSearchHandle = {
  focus: () => void;
  isFocused: () => boolean;
};

/**
 * 文件资源管理器搜索视图。
 *
 * 负责查询、键盘选择和结果操作，当前项与悬停项沿用工作台交互语义色。
 */
export const ExplorerSearch = forwardRef<ExplorerSearchHandle, Props>(
  function ExplorerSearch(
    {
      rootPath,
      onOpenFile,
      open,
      onRequestClose,
      onActiveChange,
      onRevealInTerminal,
      onAttachToAgent,
    }: Props,
    ref,
  ) {
    const { t } = useTranslation("explorer");
    const showHidden = usePreferencesStore((s) => s.showHidden);
    const visible = useViewActive(open);
    const [query, setQuery] = useViewState(`filenameQuery:${rootPath}`, "");
    const [results, setResults] = useViewState<SearchHit[]>(
      `filenameResults:${rootPath}`,
      [],
    );
    const [selectedIndex, setSelectedIndex] = useViewState(
      `filenameSelected:${rootPath}`,
      0,
    );
    const [searching, setSearching] = useState(false);
    const [truncated, setTruncated] = useViewState(
      `filenameTruncated:${rootPath}`,
      false,
    );
    const inputRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const lastKeyboardNavAt = useRef(0);
    const revealSelection = useRef(false);

    const active = query.trim().length > 0;

    useEffect(() => {
      onActiveChange?.(active);
    }, [active, onActiveChange]);

    useEffect(() => {
      if (open) {
        inputRef.current?.focus();
      } else {
        setQuery("");
        setResults([]);
        setSelectedIndex(0);
        setSearching(false);
        setTruncated(false);
      }
    }, [open]);

    const attachScroll = useViewScroll(
      "filename-results",
      scrollRef,
      results.map((hit) => hit.path),
      visible,
    );
    useViewCommand(
      "filename-search",
      JSON.stringify([query, rootPath, showHidden]),
      visible,
      () => {
        const q = query.trim();
        if (q.length < MIN_QUERY_LEN) {
          setResults([]);
          setSelectedIndex(0);
          setSearching(false);
          setTruncated(false);
          return;
        }
        setSearching(true);
        let alive = true;
        const handle = setTimeout(async () => {
          try {
            const res = await invoke<SearchResult>("fs_search", {
              root: rootPath,
              query: q,
              limit: 200,
              showHidden,
              workspace: currentWorkspaceEnv(),
            });
            if (alive) {
              setResults(res.hits);
              setTruncated(res.truncated);
              setSelectedIndex(0);
            }
          } catch (e) {
            if (alive) {
              console.error("fs_search failed:", e);
              setResults([]);
              setTruncated(false);
              setSelectedIndex(0);
            }
          } finally {
            if (alive) setSearching(false);
          }
        }, DEBOUNCE_MS);

        return () => {
          alive = false;
          clearTimeout(handle);
          setSearching(false);
        };
      },
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          requestAnimationFrame(() => {
            inputRef.current?.focus();
          });
        },
        isFocused: () => document.activeElement === inputRef.current,
      }),
      [],
    );

    useEffect(() => {
      if (revealSelection.current && visible && results.length > 0) {
        revealSelection.current = false;
        const el = scrollRef.current?.querySelector(
          `[data-index="${selectedIndex}"]`,
        );
        el?.scrollIntoView({ block: "nearest" });
      }
    }, [selectedIndex, results, visible]);

    const handleSelect = (hit: SearchHit) => {
      if (!hit.is_dir) {
        onOpenFile(hit.path);
      }
    };

    return (
      <div className={cn("flex flex-col", active && "min-h-0 flex-1")}>
        {open ? (
          <div className="relative shrink-0 px-2 py-1.5 animate-in fade-in-0 slide-in-from-top-3 duration-surface ease-emphasized">
            <HugeiconsIcon
              icon={Search01Icon}
              size={13}
              strokeWidth={2}
              className="absolute top-1/2 left-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onRequestClose();
                  return;
                }
                if (results.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    lastKeyboardNavAt.current = Date.now();
                    revealSelection.current = true;
                    setSelectedIndex((prev) => (prev + 1) % results.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    lastKeyboardNavAt.current = Date.now();
                    revealSelection.current = true;
                    setSelectedIndex(
                      (prev) => (prev - 1 + results.length) % results.length,
                    );
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    handleSelect(results[selectedIndex]);
                  }
                }
              }}
              placeholder={t("searchPlaceholder")}
              className="h-7 pr-7 pl-6.5"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                className={cn(
                  inlineCloseIconButtonClassName,
                  "absolute top-1/2 right-3 -translate-y-1/2",
                )}
                aria-label={t("clearSearch")}
              >
                <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={2} />
              </button>
            ) : null}
          </div>
        ) : null}

        {active ? (
          <div
            className="app-scrollbar min-h-0 flex-1 overflow-y-auto"
            ref={attachScroll}
          >
            <div className="py-1">
              {searching && results.length === 0 ? (
                <div className="px-3 py-2 text-[11px] text-muted-foreground">
                  {t("searching")}
                </div>
              ) : results.length === 0 ? (
                <div className="px-3 py-2 text-[11px] text-muted-foreground">
                  {t("noMatches")}
                </div>
              ) : (
                results.map((hit, index) => {
                  const url = hit.is_dir ? null : fileIconUrl(hit.name);
                  const isSelected = index === selectedIndex;
                  return (
                    <ContextMenu key={hit.path}>
                      <ContextMenuTrigger asChild>
                        <Hint content={hit.path}>
                          <button
                            aria-label={hit.path}
                            type="button"
                            data-view-row={hit.path}
                            data-index={index}
                            onClick={() => handleSelect(hit)}
                            onMouseEnter={() => {
                              if (
                                Date.now() - lastKeyboardNavAt.current >
                                250
                              ) {
                                setSelectedIndex(index);
                              }
                            }}
                            className={cn(
                              "flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs transition-colors",
                              isSelected
                                ? "bg-interactive-active text-foreground"
                                : "text-foreground hover:bg-interactive-hover",
                            )}
                          >
                            {url ? (
                              <img
                                src={url}
                                alt=""
                                className="file-type-icon size-3.5 shrink-0"
                              />
                            ) : (
                              <HugeiconsIcon
                                icon={Folder01Icon}
                                size={13}
                                strokeWidth={1.75}
                                className="shrink-0 text-muted-foreground"
                              />
                            )}
                            <span className="truncate">{hit.name}</span>
                            <span className="ml-auto truncate text-[10px] text-muted-foreground">
                              {hit.rel}
                            </span>
                          </button>
                        </Hint>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <FileActionItems
                          target={{ path: hit.path, isDir: hit.is_dir }}
                          onOpen={onOpenFile}
                          onOpenTerminal={onRevealInTerminal}
                        />
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          onSelect={() => onAttachToAgent?.(hit.path)}
                        >
                          {t("menu.attachToAgent")}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })
              )}
              {truncated && results.length > 0 ? (
                <div className="px-3 py-1.5 text-[10px] text-muted-foreground">
                  {t("partialResults")}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    );
  },
);
