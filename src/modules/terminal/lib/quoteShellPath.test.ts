import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/platform", () => ({ IS_WINDOWS: false }));

import { formatDroppedPaths, quoteShellPath } from "./quoteShellPath";

describe("quoteShellPath", () => {
  it("passes a clean path through unquoted so apps can resolve it", () => {
    expect(quoteShellPath("/Users/me/img.png")).toBe("/Users/me/img.png");
  });

  it("quotes a path containing spaces", () => {
    expect(quoteShellPath("/Users/me/My Photos/a.png")).toBe(
      "'/Users/me/My Photos/a.png'",
    );
  });

  it("escapes single quotes inside the path", () => {
    expect(quoteShellPath("/tmp/it's a file")).toBe(`'/tmp/it'\\''s a file'`);
  });

  it("leaves a clean Windows drive path unquoted on Windows and quotes backslashes on POSIX", () => {
    expect(quoteShellPath("C:\\Users\\me\\img.png", "powershell")).toBe(
      "C:\\Users\\me\\img.png",
    );
    expect(quoteShellPath("C:\\Users\\me\\img.png", "posix")).toBe(
      "'C:\\Users\\me\\img.png'",
    );
  });

  it("quotes a path with shell metacharacters", () => {
    expect(quoteShellPath("/tmp/$(whoami).png")).toBe("'/tmp/$(whoami).png'");
  });

  it("joins multiple paths with a trailing space", () => {
    expect(formatDroppedPaths(["/a/b.png", "/c/d.png"])).toBe(
      "/a/b.png /c/d.png ",
    );
  });

  it("quotes PowerShell special paths with single quotes so variables do not expand", () => {
    expect(quoteShellPath("C:\\files\\$(whoami).txt", "powershell")).toBe(
      "'C:\\files\\$(whoami).txt'",
    );
    expect(quoteShellPath("C:\\files\\a@b.txt", "powershell")).toBe(
      "'C:\\files\\a@b.txt'",
    );
    expect(quoteShellPath("C:\\files\\a & b.txt", "cmd")).toBe(
      '"C:\\files\\a & b.txt"',
    );
    expect(() => quoteShellPath("C:\\files\\%USERNAME%.txt", "cmd")).toThrow();
  });
});
