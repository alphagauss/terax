/**
 * 本文件管理跨进程共享的自定义主题读写与订阅。
 */

import {
  deleteSharedStoreKey,
  onSharedStoreChange,
  readSharedStore,
  setSharedStoreKey,
} from "@/lib/sharedStore";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { Theme } from "./types";

const themeKey = (id: string) => `theme:${id}`;

/** 从共享存储原始键值表解析自定义主题列表。 */
export function parseCustomThemes(values: Record<string, unknown>): Theme[] {
  return Object.entries(values)
    .filter(([key]) => key.startsWith("theme:"))
    .map(([, value]) => value as Theme);
}

export async function listCustomThemes(): Promise<Theme[]> {
  return parseCustomThemes(await readSharedStore("custom-themes"));
}

export function saveCustomTheme(theme: Theme): Promise<void> {
  return setSharedStoreKey("custom-themes", themeKey(theme.id), theme);
}

export function deleteCustomTheme(id: string): Promise<void> {
  return deleteSharedStoreKey("custom-themes", themeKey(id));
}

export function onCustomThemesChange(
  cb: (themes: Theme[]) => void,
): Promise<UnlistenFn> {
  return onSharedStoreChange("custom-themes", (values) => {
    if (values) {
      cb(parseCustomThemes(values));
      return;
    }
    return listCustomThemes().then(cb);
  });
}
