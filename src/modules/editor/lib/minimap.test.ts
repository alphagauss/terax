/**
 * 本文件验证代码缩略图（Minimap）的比例布局、点击/拖拽/滚轮交互、
 * 窄屏自动隐藏、动态开关重配以及四类状态标记的绘制不变量。
 */

// @vitest-environment happy-dom

import { setDiagnostics } from "@codemirror/lint";
import { uncollapseUnchanged, unifiedMergeView } from "@codemirror/merge";
import {
  openSearchPanel,
  search,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitChangeGutter, setQuickDiffBaseline } from "./gitGutter";
import {
  computeMinimapLayout,
  MAX_CANVAS_PIXEL_DIMENSION,
  MINIMAP_LINE_HEIGHT,
  MINIMAP_MIN_EDITOR_WIDTH,
  MINIMAP_MIN_SLIDER_HEIGHT,
  minimapCompartment,
  minimapExtension,
  reconfigureMinimap,
  scrollTopForSliderDrag,
  scrollTopForTrackClick,
  shouldShowMinimap,
} from "./minimap";

let view: EditorView | null = null;

function createMockContext(options?: { isContextLost?: () => boolean }) {
  const fillCalls: {
    fillStyle: string;
    alpha: number;
    x: number;
    y: number;
    w: number;
    h: number;
  }[] = [];
  const ctx = {
    fillStyle: "",
    globalAlpha: 1,
    isContextLost: vi.fn(() => options?.isContextLost?.() ?? false),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(() => {
      ctx.globalAlpha = 1;
    }),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillCalls.push({
        fillStyle: String(ctx.fillStyle),
        alpha: ctx.globalAlpha,
        x,
        y,
        w,
        h,
      });
    }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fillCalls };
}

function setupCanvasAndRaf(options?: { isContextLost?: () => boolean }) {
  const { ctx, fillCalls } = createMockContext(options);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  return { ctx, fillCalls };
}

function mockEditorGeometry(
  editorView: EditorView,
  dims: {
    width: number;
    height: number;
    scrollHeight: number;
    clientHeight: number;
    scrollbarWidth?: number;
    scrollTop?: number;
    scrollLeft?: number;
  },
) {
  let scrollTop = dims.scrollTop ?? 0;
  let scrollLeft = dims.scrollLeft ?? 0;
  let width = dims.width;
  const scrollbarWidth = dims.scrollbarWidth ?? 10;

  Object.defineProperty(editorView.dom, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: dims.height,
      width,
      height: dims.height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  });
  Object.defineProperties(editorView.dom, {
    clientWidth: { configurable: true, get: () => width },
    clientHeight: { configurable: true, get: () => dims.height },
  });
  Object.defineProperties(editorView.scrollDOM, {
    offsetTop: { configurable: true, get: () => 0 },
    offsetWidth: { configurable: true, get: () => width },
    clientWidth: {
      configurable: true,
      get: () => Math.max(0, width - scrollbarWidth),
    },
    offsetHeight: { configurable: true, get: () => dims.height },
    clientHeight: { configurable: true, get: () => dims.clientHeight },
    scrollHeight: { configurable: true, get: () => dims.scrollHeight },
    scrollWidth: { configurable: true, get: () => width },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(
          0,
          Math.min(value, Math.max(0, dims.scrollHeight - dims.clientHeight)),
        );
      },
    },
    scrollLeft: {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = Math.max(0, value);
      },
    },
  });

  return {
    getScrollTop: () => scrollTop,
    setWidth: (nextWidth: number) => {
      width = nextWidth;
    },
    setScrollLeft: (nextLeft: number) => {
      scrollLeft = nextLeft;
    },
  };
}

afterEach(() => {
  view?.destroy();
  view = null;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("minimap layout geometry", () => {
  it("keeps short documents unshifted and clamps slider within content height", () => {
    const layoutTop = computeMinimapLayout({
      lineCount: 40,
      viewportHeight: 300,
      scrollTop: 0,
      scrollHeight: 800,
      clientHeight: 300,
    });
    expect(layoutTop.totalMinimapHeight).toBe(40 * MINIMAP_LINE_HEIGHT);
    expect(layoutTop.minimapScrollTop).toBe(0);
    expect(layoutTop.sliderTop).toBe(0);
    expect(layoutTop.sliderHeight).toBeCloseTo((300 / 800) * 120);
    expect(layoutTop.firstVisibleLine).toBe(1);
    expect(layoutTop.lastVisibleLine).toBe(40);

    const layoutBottom = computeMinimapLayout({
      lineCount: 40,
      viewportHeight: 300,
      scrollTop: 500,
      scrollHeight: 800,
      clientHeight: 300,
    });
    expect(layoutBottom.minimapScrollTop).toBe(0);
    expect(layoutBottom.sliderTop + layoutBottom.sliderHeight).toBeCloseTo(120);
  });

  it("proportionally scrolls both slider and minimap viewport on long files", () => {
    const input = {
      lineCount: 2000,
      viewportHeight: 300,
      scrollHeight: 40000,
      clientHeight: 300,
    };

    const atStart = computeMinimapLayout({ ...input, scrollTop: 0 });
    expect(atStart.sliderTop).toBe(0);
    expect(atStart.minimapScrollTop).toBe(0);
    expect(atStart.sliderHeight).toBeGreaterThanOrEqual(
      MINIMAP_MIN_SLIDER_HEIGHT,
    );
    expect(atStart.firstVisibleLine).toBe(1);

    const atMiddle = computeMinimapLayout({
      ...input,
      scrollTop: (input.scrollHeight - input.clientHeight) / 2,
    });
    const logicalMid = atMiddle.sliderTop + atMiddle.minimapScrollTop;
    expect(logicalMid).toBeCloseTo(
      0.5 * (atMiddle.totalMinimapHeight - atMiddle.sliderHeight),
      4,
    );
    expect(atMiddle.firstVisibleLine).toBeGreaterThan(1);
    expect(atMiddle.lastVisibleLine).toBeLessThan(input.lineCount);

    const atEnd = computeMinimapLayout({
      ...input,
      scrollTop: input.scrollHeight - input.clientHeight,
    });
    expect(atEnd.sliderTop + atEnd.sliderHeight).toBeCloseTo(300);
    expect(atEnd.minimapScrollTop + 300).toBeCloseTo(atEnd.totalMinimapHeight);
    expect(atEnd.lastVisibleLine).toBe(input.lineCount);
  });

  it("maps slider drag and track clicks back to accurate scrollTop values", () => {
    const layout = computeMinimapLayout({
      lineCount: 1000,
      viewportHeight: 300,
      scrollTop: 0,
      scrollHeight: 20000,
      clientHeight: 300,
    });

    expect(scrollTopForSliderDrag(layout, 0, 0)).toBe(0);
    expect(scrollTopForSliderDrag(layout, layout.maxSliderTop, 0)).toBeCloseTo(
      layout.maxScrollTop,
    );

    const midClick = scrollTopForTrackClick(layout, 150);
    expect(midClick).toBeGreaterThan(0);
    expect(midClick).toBeLessThan(layout.maxScrollTop);

    const endClick = scrollTopForTrackClick(
      computeMinimapLayout({
        lineCount: 1000,
        viewportHeight: 300,
        scrollTop: 19700,
        scrollHeight: 20000,
        clientHeight: 300,
      }),
      300,
    );
    expect(endClick).toBeCloseTo(19700);
  });

  it("enforces the minimum width auto-hide threshold", () => {
    expect(shouldShowMinimap(MINIMAP_MIN_EDITOR_WIDTH - 1, 400)).toBe(false);
    expect(shouldShowMinimap(MINIMAP_MIN_EDITOR_WIDTH, 400)).toBe(true);
    expect(shouldShowMinimap(600, 20)).toBe(false);
  });
});

describe("minimap CodeMirror integration", () => {
  it("auto-hides below 360px, shows above 360px, and supports click/drag/wheel scrolling", () => {
    setupCanvasAndRaf();

    const lines = Array.from(
      { length: 300 },
      (_, i) => `const line${i} = ${i};`,
    ).join("\n");
    const parent = document.createElement("div");
    document.body.append(parent);

    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: lines,
        extensions: [minimapCompartment.of(minimapExtension())],
      }),
    });

    const geom = mockEditorGeometry(view, {
      width: 320,
      height: 300,
      scrollHeight: 6000,
      clientHeight: 300,
      scrollbarWidth: 10,
    });
    // 触发一次视图更新使插件按 mocked 尺寸重新测量。
    view.dispatch({ selection: { anchor: 1 } });

    const minimapEl = view.dom.querySelector<HTMLDivElement>(".cm-minimap");
    expect(minimapEl).not.toBeNull();
    expect(minimapEl?.hidden).toBe(true);
    expect(view.dom.classList.contains("cm-has-minimap")).toBe(false);

    // 放宽到 >= 360px 后应显示并贴合滚动条左侧。
    geom.setWidth(640);
    view.dispatch({ selection: { anchor: 2 } });
    expect(minimapEl?.hidden).toBe(false);
    expect(view.dom.classList.contains("cm-has-minimap")).toBe(true);
    expect(minimapEl?.style.right).toBe("10px");

    // 模拟点击 Minimap 下部轨道跳转，再继续拖拽。
    Object.defineProperty(minimapEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 530,
        top: 0,
        right: 630,
        bottom: 300,
        width: 100,
        height: 300,
        x: 530,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    minimapEl?.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientY: 200,
        pointerId: 1,
      }),
    );
    const afterClick = geom.getScrollTop();
    expect(afterClick).toBeGreaterThan(0);
    expect(minimapEl?.classList.contains("cm-minimap-dragging")).toBe(true);

    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        clientY: 280,
        pointerId: 1,
      }),
    );
    expect(geom.getScrollTop()).toBeGreaterThan(afterClick);

    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 1,
      }),
    );
    expect(minimapEl?.classList.contains("cm-minimap-dragging")).toBe(false);

    // 模拟滚轮事件透传到 scrollDOM，并验证水平滚动阴影切换。
    const beforeWheel = geom.getScrollTop();
    minimapEl?.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -120,
      }),
    );
    expect(geom.getScrollTop()).toBe(Math.max(0, beforeWheel - 120));

    geom.setScrollLeft(24);
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(minimapEl?.classList.contains("cm-minimap-shadow")).toBe(true);

    // 动态关闭扩展后应清理 DOM 与类名。
    reconfigureMinimap(view, false);
    expect(view.dom.querySelector(".cm-minimap")).toBeNull();
    expect(view.dom.classList.contains("cm-has-minimap")).toBe(false);
  });

  it("renders selection, search matches, git changes, and diagnostics without redrawing on short-doc scroll", () => {
    const { ctx, fillCalls } = setupCanvasAndRaf();

    const parent = document.createElement("div");
    document.body.append(parent);

    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "alpha target\nbeta\ngamma target\ndelta",
        selection: { anchor: 0, head: 5 },
        extensions: [
          search(),
          gitChangeGutter,
          minimapCompartment.of(minimapExtension()),
        ],
      }),
    });

    mockEditorGeometry(view, {
      width: 640,
      height: 300,
      scrollHeight: 300,
      clientHeight: 300,
    });

    view.dom.style.setProperty("--cm-selection-background", "rgb(10, 20, 30)");
    view.dom.style.setProperty("--search-match-background", "rgb(40, 50, 60)");
    view.dom.style.setProperty("--editor-git-added", "rgb(70, 80, 90)");
    view.dom.style.setProperty("--editor-git-deleted", "rgb(170, 30, 40)");
    view.dom.style.setProperty("--editor-git-modified", "rgb(1, 2, 3)");
    view.dom.style.setProperty("--destructive", "rgb(200, 10, 10)");

    openSearchPanel(view);
    view.dispatch({
      effects: [
        // 第 2 行由 "old" 改为 "beta"，产生 modified 区间。
        setQuickDiffBaseline.of("alpha target\nold\ngamma target\ndelta"),
        setSearchQuery.of(new SearchQuery({ search: "target" })),
      ],
    });
    view.dispatch(
      setDiagnostics(view.state, [
        { from: 0, to: 5, severity: "error", message: "boom" },
      ]),
    );

    const colors = new Set(fillCalls.map((call) => call.fillStyle));
    expect(colors.has("rgb(10, 20, 30)")).toBe(true);
    expect(colors.has("rgb(40, 50, 60)")).toBe(true);
    expect(colors.has("rgb(70, 80, 90)")).toBe(true);
    expect(colors.has("rgb(170, 30, 40)")).toBe(true);
    expect(colors.has("rgb(1, 2, 3)")).toBe(false);
    expect(colors.has("rgb(200, 10, 10)")).toBe(true);

    // 验证修改行的左侧 diff 槽按滚动条概览规则以 0.65 透明度分左右双列绘制红/绿。
    const deletedLane = fillCalls.find(
      (call) => call.fillStyle === "rgb(170, 30, 40)" && call.x === 1,
    );
    const addedLane = fillCalls.find(
      (call) => call.fillStyle === "rgb(70, 80, 90)" && call.x === 3,
    );
    expect(deletedLane?.w).toBe(2);
    expect(deletedLane?.alpha).toBeCloseTo(0.65);
    expect(addedLane?.w).toBe(2);
    expect(addedLane?.alpha).toBeCloseTo(0.65);

    // 短文档滚动只更新滑块位置，不应触发多余的 Canvas 重绘。
    const clearCallsBeforeScroll = (ctx.clearRect as ReturnType<typeof vi.fn>)
      .mock.calls.length;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect((ctx.clearRect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      clearCallsBeforeScroll,
    );
  });

  it("defers initial draw until .cm-editor styles mount, clamps extreme canvas height, and adapts container background", () => {
    const heightSetter = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      "height",
    );
    const assignedHeights: number[] = [];
    if (heightSetter?.set && heightSetter.get) {
      Object.defineProperty(HTMLCanvasElement.prototype, "height", {
        configurable: true,
        get() {
          return heightSetter.get?.call(this);
        },
        set(value: number) {
          if (this.className.includes("cm-minimap-canvas")) {
            assignedHeights.push(value);
          }
          heightSetter.set?.call(this, value);
        },
      });
    }

    try {
      setupCanvasAndRaf();
      const parent = document.createElement("div");
      document.body.append(parent);

      // 模拟同步 rAF 在 new EditorView 构造尚未添加 .cm-editor 时运行：不应提前绘制。
      view = new EditorView({
        parent,
        state: EditorState.create({
          doc: "line1\nline2\nline3",
          extensions: [minimapCompartment.of(minimapExtension())],
        }),
      });
      expect(assignedHeights).toEqual([]);

      // 即使 scrollDOM.clientHeight 出现异常极大值，也应限制在 MAX_CANVAS_PIXEL_DIMENSION 内。
      mockEditorGeometry(view, {
        width: 640,
        height: 50000,
        scrollHeight: 50000,
        clientHeight: 50000,
      });
      view.dispatch({ selection: { anchor: 1 } });

      const canvas =
        view.dom.querySelector<HTMLCanvasElement>(".cm-minimap-canvas");
      const minimapEl = view.dom.querySelector<HTMLDivElement>(".cm-minimap");
      expect(canvas).not.toBeNull();
      expect(canvas!.height).toBeLessThanOrEqual(MAX_CANVAS_PIXEL_DIMENSION);
      expect(
        assignedHeights.every((h) => h <= MAX_CANVAS_PIXEL_DIMENSION),
      ).toBe(true);

      // 当宿主背景为透明时回退到主题 --background；当宿主具备具体背景色时清除覆盖变量以继承编辑器背景。
      expect(minimapEl?.style.getPropertyValue("--cm-minimap-bg")).toBe(
        "var(--background)",
      );
      view.dom.style.backgroundColor = "rgb(31, 31, 31)";
      view.dispatch({
        effects: minimapCompartment.reconfigure(minimapExtension()),
      });
      const updatedMinimapEl =
        view.dom.querySelector<HTMLDivElement>(".cm-minimap");
      expect(updatedMinimapEl?.style.getPropertyValue("--cm-minimap-bg")).toBe(
        "",
      );
    } finally {
      if (heightSetter) {
        Object.defineProperty(
          HTMLCanvasElement.prototype,
          "height",
          heightSetter,
        );
      }
    }
  });

  it("hides canvas on context loss and automatically redraws once context is restored", () => {
    let contextLost = false;
    const { ctx } = setupCanvasAndRaf({ isContextLost: () => contextLost });

    const parent = document.createElement("div");
    document.body.append(parent);

    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "alpha\nbeta\ngamma",
        extensions: [minimapCompartment.of(minimapExtension())],
      }),
    });

    mockEditorGeometry(view, {
      width: 640,
      height: 300,
      scrollHeight: 300,
      clientHeight: 300,
    });
    view.dispatch({ selection: { anchor: 1 } });

    const canvas =
      view.dom.querySelector<HTMLCanvasElement>(".cm-minimap-canvas")!;
    expect(canvas.classList.contains("cm-minimap-canvas-lost")).toBe(false);

    // 触发 contextlost：应阻止默认行为并隐藏 Canvas，避免浏览器显示白屏哭脸占位。
    contextLost = true;
    const lostEvent = new Event("contextlost", { cancelable: true });
    canvas.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);
    expect(canvas.classList.contains("cm-minimap-canvas-lost")).toBe(true);

    // 失效期间触发更新不应绘制也不应取消隐藏态。
    const clearsBeforeLostUpdate = (ctx.clearRect as ReturnType<typeof vi.fn>)
      .mock.calls.length;
    view.dispatch({ selection: { anchor: 2 } });
    expect((ctx.clearRect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      clearsBeforeLostUpdate,
    );
    expect(canvas.classList.contains("cm-minimap-canvas-lost")).toBe(true);

    // 触发 contextrestored 后应自动重绘并恢复可见，无需用户滚动。
    contextLost = false;
    canvas.dispatchEvent(new Event("contextrestored"));
    expect(canvas.classList.contains("cm-minimap-canvas-lost")).toBe(false);
    expect(
      (ctx.clearRect as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(clearsBeforeLostUpdate);
  });

  it("projects unified diff deletion blocks and collapsed unchanged sections accurately", () => {
    const { fillCalls } = setupCanvasAndRaf();
    const baseLines = Array.from(
      { length: 120 },
      (_, i) => `const item${i} = ${i};`,
    );
    const modLines = [...baseLines];
    // 在第 51 行处删除 20 行并替换为 2 行，前后未改动区间由 collapseUnchanged 折叠。
    modLines.splice(50, 20, "const nextA = 1;", "const nextB = 2;");

    const parent = document.createElement("div");
    document.body.append(parent);

    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: modLines.join("\n"),
        extensions: [
          search(),
          unifiedMergeView({
            original: baseLines.join("\n"),
            mergeControls: false,
            gutter: false,
            collapseUnchanged: { margin: 3, minSize: 6 },
          }),
          minimapCompartment.of(minimapExtension()),
        ],
      }),
    });

    mockEditorGeometry(view, {
      width: 640,
      height: 300,
      scrollHeight: 600,
      clientHeight: 300,
    });
    view.dom.style.setProperty(
      "--diff-removed-line-background",
      "rgb(90, 10, 10)",
    );
    view.dom.style.setProperty(
      "--diff-inserted-line-background",
      "rgb(10, 90, 10)",
    );
    view.dom.style.setProperty("--search-match-background", "rgb(220, 180, 0)");
    openSearchPanel(view);
    // 搜索 "const"：折叠段中有上百处匹配，但仅应绘制当前未折叠可见行内的匹配，不绘制到折叠条上。
    view.dispatch({
      selection: { anchor: 1 },
      effects: setSearchQuery.of(new SearchQuery({ search: "const" })),
    });

    const slider = view.dom.querySelector<HTMLDivElement>(".cm-minimap-slider");
    if (!slider) throw new Error("missing minimap slider");
    // 折叠态共 1 + 3 + 20(删除) + 2(新增) + 3 + 1 = 30 个视觉行，总高 90px < 视口 300px。
    const collapsedSliderHeight = Number.parseFloat(slider.style.height);
    expect(collapsedSliderHeight).toBeCloseTo(
      (300 / 600) * (30 * MINIMAP_LINE_HEIGHT),
    );

    const searchOnFirstCollapsedRow = fillCalls.find(
      (call) => call.fillStyle === "rgb(220, 180, 0)" && call.y === 0,
    );
    const searchOnVisibleAddedRow = fillCalls.find(
      (call) =>
        call.fillStyle === "rgb(220, 180, 0)" &&
        call.y === 24 * MINIMAP_LINE_HEIGHT,
    );
    expect(searchOnFirstCollapsedRow).toBeUndefined();
    expect(searchOnVisibleAddedRow).toBeDefined();

    const deletedBg = fillCalls.find(
      (call) => call.fillStyle === "rgb(90, 10, 10)" && call.w === 100,
    );
    const addedBg = fillCalls.find(
      (call) => call.fillStyle === "rgb(10, 90, 10)" && call.w === 100,
    );
    expect(deletedBg?.h).toBe(20 * MINIMAP_LINE_HEIGHT);
    expect(addedBg?.h).toBe(2 * MINIMAP_LINE_HEIGHT);

    // 展开顶部折叠块后，总视觉行增加，滑块高度同步重算。
    view.dispatch({ effects: uncollapseUnchanged.of(0) });
    const expandedSliderHeight = Number.parseFloat(slider.style.height);
    expect(expandedSliderHeight).toBeGreaterThan(collapsedSliderHeight);
  });
});
