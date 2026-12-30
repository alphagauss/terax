/** 终端粘贴优先处理文件路径；远端拒绝宿主文件，内存图片不会生成临时文件。 */
import { shellDialect } from "@/lib/shellQuote";
import { writeClipboardText } from "@/lib/clipboard";
import { readClipboardFiles } from "@/modules/file-actions/clipboard";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { formatDroppedPaths } from "@/modules/terminal/lib/quoteShellPath";
import { toast } from "sonner";
import { reportError } from "@/lib/errors";
import i18n from "@/i18n";

/** 拖放与粘贴共用终端宿主文件策略，不上传文件或自动提交命令。 */
export function terminalFilePaths(paths: string[], shell?: string): string {
  if (!paths.length) return "";
  if (currentWorkspaceEnv().kind !== "local") {
    toast.info(i18n.t("common:fileActions.remoteFileInputRejected"));
    return "";
  }
  try {
    return formatDroppedPaths(
      [...new Set(paths)],
      shellDialect(shell ?? "") ?? undefined,
    );
  } catch {
    toast.info(i18n.t("common:fileActions.cmdPathRejected"));
    return "";
  }
}

// Linux 文本读取使用原生插件，其他平台维持浏览器文本剪贴板入口。
const IS_LINUX =
  typeof navigator !== "undefined" &&
  /Linux/.test(navigator.userAgent) &&
  !/Android/.test(navigator.userAgent);

function webClipboard(): Clipboard | null {
  if (typeof navigator === "undefined") return null;
  return navigator.clipboard ?? null;
}

export async function readTerminalClipboard(shell?: string): Promise<string> {
  try {
    const paths = await readClipboardFiles();
    if (paths.length) return terminalFilePaths(paths, shell);
  } catch (cause) {
    reportError(i18n.t("common:fileActions.clipboardReadFailed"), {
      error: cause,
    });
    return "";
  }
  if (IS_LINUX) {
    try {
      const { readText } = await import("@tauri-apps/plugin-clipboard-manager");
      return await readText();
    } catch {}
  }
  try {
    return (await webClipboard()?.readText()) ?? "";
  } catch {
    return "";
  }
}

export async function writeTerminalClipboard(text: string): Promise<void> {
  try {
    await writeClipboardText(text);
  } catch {}
}
