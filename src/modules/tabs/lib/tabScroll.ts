/**
 * 本文件封装 Workbench 标签栏横向滚动视口的边缘渐隐和目标标签定位计算。
 * 使用未缩放布局像素并仅操作标签栏自身 scrollLeft，避免 zoom-content 缩放偏差或连带滚动祖先。
 */

import { prefersReducedMotion } from "@/lib/motion";

export const TAB_EDGE_FADE_PX = 16;
const TAB_REVEAL_INSET_PX = TAB_EDGE_FADE_PX + 4;
const SCROLL_EPSILON_PX = 2;

/** 判断横向标签滚动视口是否存在可滚动溢出（预留容差避免高分屏舍入抖动）。 */
export function hasTabBarOverflow(
  container: Pick<HTMLElement, "clientWidth" | "scrollWidth"> | null,
): boolean {
  return (
    !!container &&
    container.clientWidth > 0 &&
    container.scrollWidth - container.clientWidth > SCROLL_EPSILON_PX
  );
}

/** 按当前可滚动方向生成有界宽度的边缘渐隐遮罩，无可滚方向时返回 undefined。 */
export function tabScrollMaskImage(
  container: Pick<
    HTMLElement,
    "scrollLeft" | "clientWidth" | "scrollWidth"
  > | null,
  fadePx = TAB_EDGE_FADE_PX,
): string | undefined {
  if (!container || !hasTabBarOverflow(container)) return undefined;
  const maxScrollLeft = container.scrollWidth - container.clientWidth;
  const fadeLeft = container.scrollLeft > SCROLL_EPSILON_PX;
  const fadeRight = container.scrollLeft < maxScrollLeft - SCROLL_EPSILON_PX;
  if (!fadeLeft && !fadeRight) return undefined;
  const start = fadeLeft ? `transparent, black ${fadePx}px` : "black";
  const end = fadeRight
    ? `black calc(100% - ${fadePx}px), transparent`
    : "black";
  return `linear-gradient(to right, ${start}, ${end})`;
}

/**
 * 解析目标标签在滚动视口内容坐标系中的未缩放起止位置。
 * 优先沿 offsetParent 累加布局坐标；无法抵达容器时回退到按缩放比换算后的视口坐标。
 */
function resolveTargetContentSpan(
  container: HTMLElement,
  target: HTMLElement,
): { left: number; right: number } | null {
  if (target.offsetWidth > 0) {
    let left = 0;
    let node: Element | null = target;
    while (node && node !== container) {
      const htmlNode = node as HTMLElement;
      left += htmlNode.offsetLeft;
      node = htmlNode.offsetParent;
    }
    if (node === container) {
      return { left, right: left + target.offsetWidth };
    }
  }

  const viewport = container.getBoundingClientRect();
  const bounds = target.getBoundingClientRect();
  if (viewport.width <= 0 || container.clientWidth <= 0) return null;
  const scale = viewport.width / container.clientWidth;
  const viewLeft = viewport.left + container.clientLeft * scale;
  return {
    left: container.scrollLeft + (bounds.left - viewLeft) / scale,
    right: container.scrollLeft + (bounds.right - viewLeft) / scale,
  };
}

/**
 * 计算将目标标签完整滚入横向视口所需的目标 scrollLeft。
 * 对应侧存在未滚完内容时自动预留边缘渐隐安全边距，已在安全区内则返回 null。
 */
export function computeTabScrollLeft(
  container: HTMLElement,
  target: HTMLElement,
  edgeInset = TAB_REVEAL_INSET_PX,
): number | null {
  if (!hasTabBarOverflow(container)) return null;
  const maxScrollLeft = container.scrollWidth - container.clientWidth;
  const span = resolveTargetContentSpan(container, target);
  if (!span) return null;

  const { left: targetLeft, right: targetRight } = span;
  // 窄分屏下限制边距不超过视口宽度的 1/4，避免左右安全边界交叉。
  const inset = Math.min(edgeInset, Math.floor(container.clientWidth / 4));
  const safeLeft =
    container.scrollLeft +
    (container.scrollLeft > SCROLL_EPSILON_PX ? inset : 0);
  const safeRight =
    container.scrollLeft +
    container.clientWidth -
    (container.scrollLeft < maxScrollLeft - SCROLL_EPSILON_PX ? inset : 0);

  let desired: number | null = null;
  if (
    targetLeft < safeLeft ||
    targetRight - targetLeft >= safeRight - safeLeft
  ) {
    const raw = Math.floor(targetLeft - inset);
    desired =
      raw <= SCROLL_EPSILON_PX ? 0 : Math.min(maxScrollLeft, Math.max(0, raw));
  } else if (targetRight > safeRight) {
    const raw = Math.ceil(targetRight - container.clientWidth + inset);
    desired =
      raw >= maxScrollLeft - SCROLL_EPSILON_PX
        ? maxScrollLeft
        : Math.min(maxScrollLeft, raw);
  }

  return desired !== null && Math.abs(desired - container.scrollLeft) > 0.5
    ? desired
    : null;
}

/** 将指定标签完整滚入横向标签栏视口，减少动态效果设置下直接定位。 */
export function scrollTabIntoView(
  container: HTMLElement | null,
  tabId: number,
  options?: { behavior?: ScrollBehavior; edgeInset?: number },
): boolean {
  if (!container) return false;
  const target = container.querySelector<HTMLElement>(
    `[data-tab-id="${tabId}"]`,
  );
  if (!target) return false;
  const nextScrollLeft = computeTabScrollLeft(
    container,
    target,
    options?.edgeInset ?? TAB_REVEAL_INSET_PX,
  );
  if (nextScrollLeft === null) return false;
  const behavior =
    options?.behavior ?? (prefersReducedMotion() ? "auto" : "smooth");
  if (behavior === "auto" || typeof container.scrollTo !== "function") {
    container.scrollLeft = nextScrollLeft;
  } else {
    container.scrollTo({ left: nextScrollLeft, behavior });
  }
  return true;
}
