/**
 * 本文件锁定隔离预览 iframe 的 sandbox 权限与握手生命周期不变量：
 * 1. 必须包含 allow-forms 以确保搜索工具栏表单提交可用；
 * 2. 必须包含 allow-downloads 以交由宿主 WebView 统一弹出原生保存对话框；
 * 3. 严禁开放 allow-top-navigation*，防止预览内容劫持主窗口。
 */

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import tauriConfig from "../../../src-tauri/tauri.conf.json";
import type { PreviewBinaryLoadResult } from "./binaryLoader";
import { mountFileViewerFrame } from "./frameHost";
import { readTeraxViewerThemeTokens } from "./viewerTheme";

const tokens = readTeraxViewerThemeTokens("dark");

function mountWhileReading() {
  const container = document.createElement("div");
  document.body.append(container);
  const iframe = document.createElement("iframe");
  const target = { postMessage: vi.fn() };
  let frameUrl = "";
  // 拦截导航，避免 happy-dom 发起网络请求。
  Object.defineProperties(iframe, {
    src: {
      get: () => "",
      set: (url: string) => {
        frameUrl = url;
      },
    },
    contentWindow: { value: target },
  });
  vi.spyOn(document, "createElement").mockReturnValueOnce(iframe);
  let finishRead!: (result: PreviewBinaryLoadResult) => void;
  const reading = new Promise<PreviewBinaryLoadResult>((resolve) => {
    finishRead = resolve;
  });
  const loadSource = vi.fn(() => reading);
  const controller = new AbortController();
  const onReadable = vi.fn();
  const result = mountFileViewerFrame({
    container,
    filename: "sample.docx",
    loadSource,
    locale: "zh-CN",
    theme: "dark",
    tokens,
    signal: controller.signal,
    onReadable,
  });
  const buffer = new ArrayBuffer(4);
  return {
    iframe,
    frameUrl: () => frameUrl,
    buffer,
    result,
    loadSource,
    onReadable,
    postMessage: target.postMessage,
    send(type: string) {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type },
          origin: location.origin,
          source: target as unknown as MessageEventSource,
        }),
      );
    },
    finishRead: () =>
      finishRead({ kind: "ok", buffer, size: buffer.byteLength }),
    cancel: () => controller.abort(),
  };
}

describe("mountFileViewerFrame", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("allows same-origin frames in the packaged application", () => {
    const frameAncestors = tauriConfig.app.security.csp
      .split(";")
      .map((directive) => directive.trim())
      .filter((directive) => directive.startsWith("frame-ancestors"));
    expect(frameAncestors).toEqual(["frame-ancestors 'self'"]);
  });

  it.each(["frame", "file"])(
    "transfers the buffer once when the %s is ready first",
    async (first) => {
      const preview = mountWhileReading();
      try {
        expect(preview.loadSource).toHaveBeenCalledOnce();
        if (first === "frame") {
          expect(preview.frameUrl()).toBe("/file-viewer/frame.html#word");
          expect(preview.iframe.getAttribute("sandbox")?.split(/\s+/)).toEqual([
            "allow-scripts",
            "allow-same-origin",
            "allow-forms",
            "allow-downloads",
            "allow-modals",
          ]);
          preview.send("terax-file-viewer-ready");
        } else {
          preview.finishRead();
          await Promise.resolve();
        }
        expect(preview.postMessage).not.toHaveBeenCalled();
        if (first === "frame") preview.finishRead();
        preview.send("terax-file-viewer-ready");
        await vi.waitFor(() =>
          expect(preview.postMessage).toHaveBeenCalledOnce(),
        );
        const [message, origin, transfer] = preview.postMessage.mock.calls[0];
        expect(message.type).toBe("terax-file-viewer-open");
        expect(origin).toBe(location.origin);
        expect(message.buffer).toBe(preview.buffer);
        expect(transfer[0]).toBe(preview.buffer);
        if (first === "frame") {
          preview.send("terax-file-viewer-readable");
          preview.send("terax-file-viewer-readable");
          expect(preview.onReadable).toHaveBeenCalledOnce();
        }
        preview.send("terax-file-viewer-loaded");
        const result = await preview.result;
        expect(result.kind).toBe("ready");
        if (result.kind !== "ready") return;
        result.mounted.setTheme("light", tokens);
        expect(preview.postMessage.mock.calls[1]?.[0]).toMatchObject({
          type: "terax-file-viewer-theme",
          theme: "light",
        });
      } finally {
        preview.cancel();
      }
      expect(preview.iframe.isConnected).toBe(false);
    },
  );

  it("removes an already readable frame when background rendering fails", async () => {
    const preview = mountWhileReading();
    const rejected = expect(preview.result).rejects.toThrow("Preview failed");
    try {
      preview.finishRead();
      preview.send("terax-file-viewer-ready");
      await vi.waitFor(() =>
        expect(preview.postMessage).toHaveBeenCalledOnce(),
      );
      preview.send("terax-file-viewer-readable");
      expect(preview.onReadable).toHaveBeenCalledOnce();
      preview.send("terax-file-viewer-error");
      await rejected;
      expect(preview.iframe.isConnected).toBe(false);
    } finally {
      preview.cancel();
    }
  });

  it("allows reads beyond the parse limit and discards late data after cancellation", async () => {
    const previews = Array.from({ length: 3 }, mountWhileReading);
    const results = Promise.allSettled(
      previews.map((preview) => preview.result),
    );
    try {
      for (const preview of previews)
        expect(preview.loadSource).toHaveBeenCalledOnce();
    } finally {
      for (const preview of previews) preview.cancel();
    }
    expect((await results).map(({ status }) => status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
    ]);
    for (const preview of previews) {
      preview.finishRead();
      preview.send("terax-file-viewer-ready");
      expect(preview.iframe.isConnected).toBe(false);
      expect(preview.postMessage).not.toHaveBeenCalled();
    }
  });
});
