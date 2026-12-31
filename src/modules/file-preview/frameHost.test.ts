/**
 * 本文件锁定隔离预览 iframe 的 sandbox 权限与握手生命周期不变量：
 * 1. 必须包含 allow-forms 以确保搜索工具栏表单提交可用；
 * 2. 必须包含 allow-downloads 以交由宿主 WebView 统一弹出原生保存对话框；
 * 3. 严禁开放 allow-top-navigation*，防止预览内容劫持主窗口。
 */

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import tauriConfig from "../../../src-tauri/tauri.conf.json";
import { mountFileViewerFrame } from "./frameHost";
import { readTeraxViewerThemeTokens } from "./viewerTheme";

describe("mountFileViewerFrame", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("allows same-origin frames in the packaged application", () => {
    const frameAncestors = tauriConfig.app.security.csp
      .split(";")
      .map((directive) => directive.trim())
      .filter((directive) => directive.startsWith("frame-ancestors"));

    expect(frameAncestors).toEqual(["frame-ancestors 'self'"]);
  });

  it("mounts iframe with allow-forms and allow-downloads while keeping top navigation blocked", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const controller = new AbortController();
    const buffer = new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer;
    const tokens = readTeraxViewerThemeTokens("dark");

    // 拦截 iframe 的 src 赋值，避免 happy-dom 在单测环境发起真实网络请求。
    const origCreateElement = document.createElement.bind(document);
    let capturedSrc = "";
    const fakeWindow = {
      postMessage: vi.fn(),
    };
    const createSpy = vi
      .spyOn(document, "createElement")
      .mockImplementation(
        (tagName: string, options?: ElementCreationOptions) => {
          const el = origCreateElement(tagName, options);
          if (tagName.toLowerCase() === "iframe") {
            Object.defineProperty(el, "src", {
              // 返回空串避免 happy-dom 在挂载 iframe 时发起真实网络请求。
              get: () => "",
              set: (value: string) => {
                capturedSrc = value;
              },
              configurable: true,
            });
            Object.defineProperty(el, "contentWindow", {
              value: fakeWindow,
              configurable: true,
            });
          }
          return el;
        },
      );

    try {
      const mountPromise = mountFileViewerFrame({
        container,
        filename: "sample.docx",
        buffer,
        locale: "zh-CN",
        theme: "dark",
        tokens,
        signal: controller.signal,
      });

      // 等待 acquireParseSlot 微任务完成后再检查已挂载的 iframe。
      await Promise.resolve();

      const iframe = container.querySelector("iframe");
      expect(iframe).not.toBeNull();
      if (!iframe) return;

      expect(capturedSrc).toBe("/file-viewer/frame.html");
      const sandboxTokens = (iframe.getAttribute("sandbox") ?? "").split(/\s+/);
      expect(sandboxTokens).toContain("allow-scripts");
      expect(sandboxTokens).toContain("allow-same-origin");
      expect(sandboxTokens).toContain("allow-forms");
      expect(sandboxTokens).toContain("allow-downloads");
      expect(sandboxTokens).toContain("allow-modals");
      expect(
        sandboxTokens.some((token) => token.startsWith("allow-top-navigation")),
      ).toBe(false);

      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "terax-file-viewer-ready" },
          origin: location.origin,
          source: fakeWindow as unknown as MessageEventSource,
        }),
      );

      expect(fakeWindow.postMessage).toHaveBeenCalledTimes(1);
      expect(fakeWindow.postMessage.mock.calls[0]?.[0]).toMatchObject({
        type: "terax-file-viewer-open",
        filename: "sample.docx",
        locale: "zh-CN",
        theme: "dark",
      });
      // 调用方原始缓冲区不得被转移分离。
      expect(buffer.byteLength).toBe(4);

      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "terax-file-viewer-loaded" },
          origin: location.origin,
          source: fakeWindow as unknown as MessageEventSource,
        }),
      );

      const mounted = await mountPromise;
      mounted.setTheme("light", readTeraxViewerThemeTokens("light"));
      expect(fakeWindow.postMessage).toHaveBeenCalledTimes(2);
      expect(fakeWindow.postMessage.mock.calls[1]?.[0]).toMatchObject({
        type: "terax-file-viewer-theme",
        theme: "light",
      });

      mounted.dispose();
      expect(container.querySelector("iframe")).toBeNull();
    } finally {
      createSpy.mockRestore();
    }
  });
});
