/**
 * 本文件维护跨进程共享的提示词片段状态。
 * 通过共享存储单通道订阅初始化并直接应用推送快照，避免启动与写入后重复读盘。
 */

import { onSharedStoreChange } from "@/lib/sharedStore";
import { create } from "zustand";
import {
  deleteSnippet,
  loadSnippets,
  newSnippetId,
  parseSnippets,
  upsertSnippet,
  type Snippet,
} from "../lib/snippets";

type State = {
  hydrated: boolean;
  snippets: Snippet[];
  hydrate: () => Promise<void>;
  upsert: (snippet: Snippet) => void;
  remove: (id: string) => void;
};

let initPromise: Promise<void> | null = null;

export const useSnippetsStore = create<State>((set, get) => ({
  hydrated: false,
  snippets: [],
  hydrate: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        await onSharedStoreChange("ai-snippets", async (values) => {
          const snippets = values
            ? parseSnippets(values)
            : await loadSnippets();
          set({ snippets, hydrated: true });
        });
      } catch (error) {
        initPromise = null;
        throw error;
      }
    })();
    return initPromise;
  },
  upsert: (snippet) => {
    const list = get().snippets;
    const idx = list.findIndex((s) => s.id === snippet.id);
    const next =
      idx === -1
        ? [...list, snippet]
        : list.map((s) => (s.id === snippet.id ? snippet : s));
    set({ snippets: next });
    void upsertSnippet(snippet);
  },
  remove: (id) => {
    const next = get().snippets.filter((s) => s.id !== id);
    set({ snippets: next });
    void deleteSnippet(id);
  },
}));

export { newSnippetId };
