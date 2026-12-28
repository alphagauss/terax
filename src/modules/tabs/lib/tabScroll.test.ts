// @vitest-environment happy-dom

/**
 * 本文件验证标签栏横向边缘渐隐判定、zoom 缩放下的坐标换算和被裁切标签滚入视口不变量。
 */

import { describe, expect, it, vi } from "vitest";
import {
  computeTabScrollLeft,
  scrollTabIntoView,
  TAB_EDGE_FADE_PX,
  tabScrollMaskImage,
} from "./tabScroll";

function makeViewport({
  scrollLeft = 0,
  clientWidth = 400,
  scrollWidth = 1000,
  viewportLeft = 0,
  zoom = 1,
}: {
  scrollLeft?: number;
  clientWidth?: number;
  scrollWidth?: number;
  viewportLeft?: number;
  zoom?: number;
}) {
  const container = document.createElement("div");
  container.scrollLeft = scrollLeft;
  Object.defineProperty(container, "clientWidth", {
    value: clientWidth,
    configurable: true,
  });
  Object.defineProperty(container, "scrollWidth", {
    value: scrollWidth,
    configurable: true,
  });
  Object.defineProperty(container, "clientLeft", {
    value: 0,
    configurable: true,
  });
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(
    new DOMRect(viewportLeft, 0, clientWidth * zoom, 28 * zoom),
  );
  return container;
}

describe("tabScroll", () => {
  it("applies directional edge fade only when hidden tabs exist beyond 2px tolerance", () => {
    expect(
      tabScrollMaskImage({ scrollLeft: 0, clientWidth: 400, scrollWidth: 402 }),
    ).toBeUndefined();
    expect(
      tabScrollMaskImage({ scrollLeft: 0, clientWidth: 400, scrollWidth: 600 }),
    ).toBe(
      `linear-gradient(to right, black, black calc(100% - ${TAB_EDGE_FADE_PX}px), transparent)`,
    );
    expect(
      tabScrollMaskImage({
        scrollLeft: 80,
        clientWidth: 400,
        scrollWidth: 600,
      }),
    ).toBe(
      `linear-gradient(to right, transparent, black ${TAB_EDGE_FADE_PX}px, black calc(100% - ${TAB_EDGE_FADE_PX}px), transparent)`,
    );
    expect(
      tabScrollMaskImage({
        scrollLeft: 198.5,
        clientWidth: 400,
        scrollWidth: 600,
      }),
    ).toBe(
      `linear-gradient(to right, transparent, black ${TAB_EDGE_FADE_PX}px, black)`,
    );
  });

  it("clears edge fade on both sides using unscaled layout offsets even under CSS zoom", () => {
    const container = makeViewport({
      scrollLeft: 0,
      clientWidth: 400,
      scrollWidth: 1000,
      zoom: 0.9,
    });
    const list = document.createElement("div");
    Object.defineProperty(list, "offsetParent", { value: container });
    Object.defineProperty(list, "offsetLeft", { value: 0 });
    const tab = document.createElement("div");
    Object.defineProperty(tab, "offsetParent", { value: list });
    Object.defineProperty(tab, "offsetWidth", { value: 80 });

    const setLeft = (value: number) =>
      Object.defineProperty(tab, "offsetLeft", { value, configurable: true });

    // 右侧半露标签滚出渐隐区；左侧半露标签滚出渐隐区；首尾标签贴齐起止边界。
    setLeft(350);
    expect(computeTabScrollLeft(container, tab)).toBe(
      350 + 80 - 400 + TAB_EDGE_FADE_PX + 4,
    );

    container.scrollLeft = 240;
    setLeft(210);
    expect(computeTabScrollLeft(container, tab)).toBe(
      210 - (TAB_EDGE_FADE_PX + 4),
    );

    setLeft(0);
    expect(computeTabScrollLeft(container, tab)).toBe(0);

    container.scrollLeft = 500;
    setLeft(920);
    expect(computeTabScrollLeft(container, tab)).toBe(600);
  });

  it("scales rect fallback under CSS zoom and never scrolls outer containers", () => {
    const outer = document.createElement("div");
    outer.scrollLeft = 50;
    const zoom = 0.9;
    const container = makeViewport({
      scrollLeft: 0,
      clientWidth: 300,
      scrollWidth: 700,
      viewportLeft: 20,
      zoom,
    });
    const tab = document.createElement("div");
    tab.dataset.tabId = "7";
    vi.spyOn(tab, "getBoundingClientRect").mockReturnValue(
      new DOMRect(20 + 260 * zoom, 0, 90 * zoom, 28 * zoom),
    );
    container.append(tab);
    outer.append(container);

    expect(scrollTabIntoView(container, 7, { behavior: "auto" })).toBe(true);
    expect(container.scrollLeft).toBe(50 + TAB_EDGE_FADE_PX + 4);
    expect(outer.scrollLeft).toBe(50);
  });
});
