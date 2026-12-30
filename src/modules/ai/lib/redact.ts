const PATTERNS: Array<{ kind: string; re: RegExp }> = [
  { kind: "openai-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "github-token", re: /\bgh[opsur]_[A-Za-z0-9]{36,}\b/g },
  { kind: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g },
  { kind: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "slack-token", re: /\bxox[bpsare]-[A-Za-z0-9-]{10,}\b/g },
  {
    kind: "stripe-key",
    re: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g,
  },
  {
    kind: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  { kind: "bearer", re: /\bBearer\s+[A-Za-z0-9._-]{20,}/g },
  {
    kind: "env-assign",
    re: /\b((?:[A-Z][A-Z0-9_]*)?(?:API[_-]?KEY|SECRET(?:[_-]?KEY)?|ACCESS[_-]?TOKEN|AUTH[_-]?TOKEN|PASSWORD|PASSWD|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET)[A-Z0-9_]*)\s*[:=]\s*(["']?)([^\s"';|&]+)\2/gi,
  },
];

const PRIVATE_KEY_MASK = "<REDACTED:private-key>";
const PRIVATE_KEY_BOUNDARY =
  /-----(BEGIN|END) ((?:[A-Z0-9]+[ -])*PRIVATE KEY(?: BLOCK)?)-----/g;

function trimEndChars(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1])) {
    end -= 1;
  }
  return value.slice(0, end);
}

function trimStartChars(value: string, chars: string): string {
  let start = 0;
  while (start < value.length && chars.includes(value[start])) {
    start += 1;
  }
  return value.slice(start);
}

/** 屏蔽多行或 JSON 转义换行中的 PEM/OpenSSH/PGP 私钥块，保留证书、公钥和普通字面量。 */
function redactPrivateKeys(text: string): string {
  if (!text.includes("PRIVATE KEY")) return text;
  let out = "";
  let cursor = 0;
  let open: { label: string; escaped: boolean } | null = null;
  PRIVATE_KEY_BOUNDARY.lastIndex = 0;
  for (const match of text.matchAll(PRIVATE_KEY_BOUNDARY)) {
    const start = match.index;
    const end = start + match[0].length;
    const kind = match[1];
    const label = match[2];
    const before = trimEndChars(text.slice(0, start), " \t+-");
    const after = trimStartChars(text.slice(end), " \t");
    const escapedStart = (() => {
      if (!before.endsWith("n") && !before.endsWith("r")) return false;
      let slashes = 0;
      for (let i = before.length - 2; i >= 0 && before[i] === "\\"; i -= 1) {
        slashes += 1;
      }
      return slashes % 2 === 1;
    })();
    const startsLine =
      escapedStart ||
      before.length === 0 ||
      before.endsWith("\n") ||
      before.endsWith("\r");
    const escapedEnd = after.startsWith("\\n") || after.startsWith("\\r");
    const endsLine =
      after.length === 0 ||
      after.startsWith("\n") ||
      after.startsWith("\r") ||
      escapedEnd;
    if (kind === "BEGIN" && open === null && endsLine) {
      out += text.slice(cursor, start) + PRIVATE_KEY_MASK;
      open = { label, escaped: escapedEnd };
    } else if (
      kind === "END" &&
      open !== null &&
      label === open.label &&
      startsLine &&
      open.escaped === escapedStart
    ) {
      cursor = end;
      open = null;
    } else if (kind === "END" && open === null && startsLine) {
      out += PRIVATE_KEY_MASK;
      cursor = end;
    }
  }
  if (!out) return text;
  if (open === null) {
    out += text.slice(cursor);
  }
  return out;
}

export function redactSensitive(text: string): string {
  let out = redactPrivateKeys(text);
  for (const { kind, re } of PATTERNS) {
    if (kind === "env-assign") {
      out = out.replace(
        re,
        (_m, name, q, _val) => `${name}=${q}<REDACTED>${q}`,
      );
    } else {
      out = out.replace(re, `<REDACTED:${kind}>`);
    }
  }
  return out;
}
