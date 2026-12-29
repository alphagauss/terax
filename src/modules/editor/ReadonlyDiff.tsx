/** 审批、轮末预览与整轮页面共用的只读 Diff，内容只来自不可变快照。 */

import {
  addedFileDiff,
  deletedFileDiff,
} from "@/modules/editor/lib/deletedFileDiff";
import { unifiedDiffLineNumbers } from "@/modules/editor/lib/unifiedDiffLineNumbers";
import {
  scrollUnifiedDiffToFirstChange,
  UNIFIED_DIFF_THEME,
} from "@/modules/editor/lib/diffTheme";
import {
  buildSharedExtensions,
  DEFAULT_INDENT,
  FOCUSABLE_READONLY_EXTENSIONS,
  languageCompartment,
  READONLY_EXTENSIONS,
} from "@/modules/editor/lib/extensions";
import { openEditorFindPanel } from "@/modules/editor/lib/find/editorFindPanel";
import { GIT_DIFF_CONFIG } from "@/modules/editor/lib/gitDiffConfig";
import { gitChangeOverview } from "@/modules/editor/lib/gitGutter";
import {
  resolveLanguage,
  resolveLanguageSync,
} from "@/modules/editor/lib/languageResolver";
import { editorMinimap } from "@/modules/editor/lib/minimap";
import { useEditorThemeExt } from "@/modules/editor/lib/useEditorThemeExt";
import type { FindHandle } from "@/modules/find";
import { unifiedMergeView } from "@codemirror/merge";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import CodeMirror from "@uiw/react-codemirror";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";

const SHARED_EXT = buildSharedExtensions();
const PREVIEW_THEME = EditorView.theme({
  ".cm-scroller": { overflowX: "auto", overflowY: "auto" },
  ".cm-scroller::-webkit-scrollbar:horizontal": { height: "0" },
});

export const ReadonlyDiff = forwardRef<
  FindHandle,
  {
    path: string;
    before: string;
    after: string;
    preview?: boolean;
    focusable?: boolean;
  }
>(function ReadonlyDiff(
  { path, before, after, preview = false, focusable = false },
  ref,
) {
  const theme = useEditorThemeExt();
  const editorRef = useRef<EditorView | null>(null);
  const cancelInitialScrollRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      cancelInitialScrollRef.current?.();
      cancelInitialScrollRef.current = null;
    },
    [],
  );
  const [language, setLanguage] = useState<{
    path: string;
    ext: Extension | null;
  }>(() => ({ path, ext: resolveLanguageSync(path)?.ext ?? null }));
  const lang = language.path === path ? language.ext : null;
  useEffect(() => {
    if (lang) return;
    let active = true;
    void resolveLanguage(path).then((result) => {
      if (active && result) setLanguage({ path, ext: result.ext });
    });
    return () => {
      active = false;
    };
  }, [path, lang]);
  const isWholeFileDeletion = before.length > 0 && after.length === 0;
  const isWholeFileChange =
    isWholeFileDeletion || (before.length === 0 && after.length > 0);
  const extensions = useMemo(
    () => [
      ...SHARED_EXT,
      ...(preview ? [] : [editorMinimap()]),
      DEFAULT_INDENT,
      languageCompartment.of(lang ?? []),
      ...(focusable ? FOCUSABLE_READONLY_EXTENSIONS : READONLY_EXTENSIONS),
      ...(isWholeFileChange
        ? preview
          ? []
          : [isWholeFileDeletion ? deletedFileDiff : addedFileDiff]
        : [
            unifiedMergeView({
              original: before,
              diffConfig: GIT_DIFF_CONFIG,
              mergeControls: false,
              highlightChanges: true,
              gutter: false,
              syntaxHighlightDeletions: true,
              collapseUnchanged: { margin: 3, minSize: 6 },
            }),
            ...(preview ? [] : [gitChangeOverview]),
            unifiedDiffLineNumbers,
            UNIFIED_DIFF_THEME,
          ]),
      ...(preview
        ? [
            PREVIEW_THEME,
            EditorView.domEventHandlers({
              wheel(event, view) {
                if (!event.shiftKey) return false;
                view.scrollDOM.scrollLeft += event.deltaX || event.deltaY;
                event.preventDefault();
                return true;
              },
            }),
          ]
        : []),
    ],
    [before, focusable, isWholeFileChange, isWholeFileDeletion, lang, preview],
  );
  useImperativeHandle(ref, () => ({
    open: () => {
      if (editorRef.current) openEditorFindPanel(editorRef.current);
    },
  }));
  return (
    <CodeMirror
      key={`${path}:${Boolean(lang)}`}
      value={isWholeFileDeletion ? before : after}
      theme={theme}
      extensions={extensions}
      editable={false}
      height="100%"
      className="h-full"
      onCreateEditor={(view) => {
        editorRef.current = view;
        cancelInitialScrollRef.current?.();
        cancelInitialScrollRef.current =
          !preview && focusable && !isWholeFileChange
            ? scrollUnifiedDiffToFirstChange(view)
            : null;
      }}
      basicSetup={{
        lineNumbers: true,
        foldGutter: true,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        searchKeymap: true,
      }}
    />
  );
});
