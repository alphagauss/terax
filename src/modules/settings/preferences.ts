/**
 * 本文件维护当前 WebView 内的响应式偏好状态。
 * 通过共享存储单通道订阅初始化并增量同步变更，保持未改字段的引用稳定。
 */

import { onSharedStoreChange, readSharedStore } from "@/lib/sharedStore";
import { create } from "zustand";
import {
  DEFAULT_PREFERENCES,
  diffPreferences,
  parsePreferences,
  type Preferences,
} from "./store";

type State = Preferences & {
  hydrated: boolean;
  /** 幂等初始化并订阅共享设置；同一 WebView 内多次调用共享同一订阅。 */
  init: () => Promise<void>;
};

let initPromise: Promise<void> | null = null;

const FAST_BG_KIND_KEY = "terax-ui-bg-kind-shadow";
const FAST_BG_IMAGE_ID_KEY = "terax-ui-bg-image-shadow";

function mirrorBgFastPath(
  kind: Preferences["backgroundKind"],
  imageId: Preferences["backgroundImageId"],
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FAST_BG_KIND_KEY, kind);
    if (imageId) window.localStorage.setItem(FAST_BG_IMAGE_ID_KEY, imageId);
    else window.localStorage.removeItem(FAST_BG_IMAGE_ID_KEY);
  } catch {
    /* ignore */
  }
}

export function readBgFastPath(): {
  active: boolean;
  imageId: string | null;
} {
  if (typeof window === "undefined") return { active: false, imageId: null };
  try {
    const kind = window.localStorage.getItem(FAST_BG_KIND_KEY);
    const imageId = window.localStorage.getItem(FAST_BG_IMAGE_ID_KEY);
    return { active: kind === "image" && !!imageId, imageId };
  } catch {
    return { active: false, imageId: null };
  }
}

export const usePreferencesStore = create<State>((set, get) => ({
  ...DEFAULT_PREFERENCES,
  hydrated: false,
  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const applyValues = (raw: Record<string, unknown>) => {
          const next = parsePreferences(raw);
          const current = get();
          if (!current.hydrated) {
            set({ ...next, hydrated: true });
            mirrorBgFastPath(next.backgroundKind, next.backgroundImageId);
            return;
          }
          const patch = diffPreferences(current, next);
          if (Object.keys(patch).length === 0) return;
          set(patch);
          if ("backgroundKind" in patch || "backgroundImageId" in patch) {
            mirrorBgFastPath(next.backgroundKind, next.backgroundImageId);
          }
        };

        // 共享存储订阅在建连后同步推送基线快照，避免启动阶段重复读盘。
        await onSharedStoreChange("settings", (values) => {
          if (values) {
            applyValues(values);
            return;
          }
          return readSharedStore("settings").then(applyValues);
        });
      } catch (error) {
        initPromise = null;
        throw error;
      }
    })();
    return initPromise;
  },
}));
