/**
 * 本文件测试 JSON / JSONC 解析及可中止协作式树拍平边界。
 */

import { describe, expect, it } from "vitest";
import { flattenJsonTreeAsync, parseJsonDocument } from "./JsonPreview";

describe("parseJsonDocument", () => {
  it("parses JSONC comments and trailing commas without corrupting URLs", () => {
    const input = `{
      // line comment
      "url": "https://example.com/*keep*/",
      /* block comment */
      "items": [1, 2,],
    }`;

    const result = parseJsonDocument(input, true);
    expect(result).toEqual({
      ok: true,
      value: {
        url: "https://example.com/*keep*/",
        items: [1, 2],
      },
    });
  });

  it("rejects comments in strict JSON mode", () => {
    const result = parseJsonDocument(
      '{ // invalid in strict json\n "a": 1 }',
      false,
    );
    expect(result.ok).toBe(false);
  });
});

describe("flattenJsonTreeAsync", () => {
  it("flattens nested objects in expand-all mode and aborts cleanly on signal", async () => {
    const sample = { a: [1, { b: true }] };
    const expanded = await flattenJsonTreeAsync(sample, { kind: "expand-all" });
    expect(expanded.rows.map((r) => r.id)).toEqual([
      "$:open",
      "$.a:open",
      "$.a[0]",
      "$.a[1]:open",
      "$.a[1].b",
      "$.a[1]:close",
      "$.a:close",
      "$:close",
    ]);

    const controller = new AbortController();
    controller.abort();
    await expect(
      flattenJsonTreeAsync(sample, { kind: "expand-all" }, controller.signal),
    ).rejects.toThrow();
  });
});
