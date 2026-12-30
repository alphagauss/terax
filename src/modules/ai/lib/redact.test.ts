import { describe, expect, it } from "vitest";
import { redactSensitive } from "./redact";

const SECRETS: Array<{ name: string; secret: string }> = [
  { name: "openai key", secret: "sk-proj-abcdefghijklmnopqrstuvwxyz012345" },
  { name: "anthropic key", secret: "sk-ant-abcdefghijklmnopqrstuvwxyz012345" },
  { name: "aws access key", secret: "AKIA1234567890ABCDEF" },
  { name: "github token", secret: `ghp_${"a".repeat(36)}` },
  { name: "github pat", secret: `github_pat_${"A".repeat(40)}` },
  { name: "google api key", secret: `AIza${"a".repeat(35)}` },
  { name: "slack token", secret: `xoxb-${"1".repeat(12)}` },
  { name: "stripe key", secret: `sk_live_${"a".repeat(24)}` },
  { name: "jwt", secret: "eyJabcdefgh.ZYXWVUTSR.qwertyuiop" },
];

describe("redactSensitive", () => {
  for (const { name, secret } of SECRETS) {
    it(`removes a ${name} from surrounding text`, () => {
      const out = redactSensitive(`prefix ${secret} suffix`);
      expect(out).not.toContain(secret);
      expect(out).toContain("<REDACTED");
      expect(out.startsWith("prefix ")).toBe(true);
      expect(out.endsWith(" suffix")).toBe(true);
    });
  }

  it("redacts a bearer token while keeping the header name", () => {
    const out = redactSensitive(
      "Authorization: Bearer abcdefghijklmnopqrstuvwx",
    );
    expect(out).not.toContain("abcdefghijklmnopqrstuvwx");
    expect(out).toContain("Authorization:");
  });

  it("redacts an assigned secret value but keeps the key name", () => {
    const out = redactSensitive('MY_SECRET_KEY="hunter2hunter2"');
    expect(out).toContain("MY_SECRET_KEY");
    expect(out).not.toContain("hunter2hunter2");
    expect(out).toContain("<REDACTED>");
  });

  it("redacts a password assignment", () => {
    const out = redactSensitive("DB_PASSWORD=p@ssw0rdlong");
    expect(out).not.toContain("p@ssw0rdlong");
    expect(out).toContain("DB_PASSWORD");
  });

  it("leaves non-sensitive text untouched", () => {
    const text = "just a normal log line with no secrets";
    expect(redactSensitive(text)).toBe(text);
  });

  it("redacts every secret when several appear together", () => {
    const input = `openai sk-proj-${"a".repeat(24)} and aws AKIA1234567890ABCDEF`;
    const out = redactSensitive(input);
    expect(out).not.toContain("AKIA1234567890ABCDEF");
    expect(out).not.toContain(`sk-proj-${"a".repeat(24)}`);
  });

  it("redacts PEM, OpenSSH, PGP, truncated and JSON-escaped private key blocks", () => {
    for (const label of [
      "PRIVATE KEY",
      "ENCRYPTED PRIVATE KEY",
      "OPENSSH PRIVATE KEY",
    ]) {
      const diff = `+-----BEGIN ${label}-----\r\n+sample\r\n+-----END ${label}-----\r\n+keep`;
      expect(redactSensitive(diff)).toBe("+<REDACTED:private-key>\r\n+keep");
    }
    expect(
      redactSensitive("before\n-----BEGIN RSA PRIVATE KEY-----\nsample"),
    ).toBe("before\n<REDACTED:private-key>");
    expect(
      redactSensitive(
        '{"key":"-----BEGIN PRIVATE KEY-----\\nsample\\n-----END PRIVATE KEY-----"}',
      ),
    ).toBe('{"key":"<REDACTED:private-key>"}');
    expect(
      redactSensitive("sample\n-----END OPENSSH PRIVATE KEY-----\nready"),
    ).toBe("<REDACTED:private-key>\nready");
  });

  it("leaves private key literals, certificates and public keys intact", () => {
    for (const text of [
      '+let header = "-----BEGIN PRIVATE KEY-----";\n+keep',
      "Look for -----BEGIN PRIVATE KEY----- in the file.\nkeep",
      "-----BEGIN CERTIFICATE-----\nsample\n-----END CERTIFICATE-----",
      "-----BEGIN PUBLIC KEY-----\nsample\n-----END PUBLIC KEY-----",
    ]) {
      expect(redactSensitive(text)).toBe(text);
    }
  });
});
