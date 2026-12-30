import { IS_WINDOWS } from "./platform";

const WINDOWS_UNQUOTED_SAFE = /^[A-Za-z0-9_.:\\/+-]+$/;
const POSIX_UNQUOTED_SAFE = /^[A-Za-z0-9_@%+:,./-]+$/;

export function quoteShellArg(
  value: string,
  windows = IS_WINDOWS,
  unquotedWhenSafe = false,
): string {
  if (
    unquotedWhenSafe &&
    (windows ? WINDOWS_UNQUOTED_SAFE : POSIX_UNQUOTED_SAFE).test(value)
  ) {
    return value;
  }
  if (windows) {
    // PowerShell 将弯单引号也视为单引号定界符，需一并双写转义。
    return `'${value.replace(/['‘’]/g, "$&$&")}'`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export type ShellDialect = "posix" | "powershell" | "cmd";

export function shellDialect(program: string): ShellDialect | null {
  const name = program
    .split(/[\\/]/)
    .pop()
    ?.toLowerCase()
    .replace(/\.exe$/, "");
  if (name === "cmd") return "cmd";
  if (name === "powershell" || name === "pwsh") return "powershell";
  if (["bash", "zsh", "sh", "fish"].includes(name ?? "")) return "posix";
  return null;
}

export function quotePathArg(value: string, dialect: ShellDialect): string {
  if (dialect === "cmd") {
    if (/[%!"\r\n]/.test(value)) {
      throw new Error(
        `Command Prompt cannot pass this path literally: ${value}`,
      );
    }
    return WINDOWS_UNQUOTED_SAFE.test(value) ? value : `"${value}"`;
  }
  return quoteShellArg(value, dialect === "powershell", true);
}
