import { describe, expect, it } from "vitest";
import {
  formatTerminalReadResult,
  MAX_TERMINAL_OUTPUT_CHARS,
  redactTerminalSecrets,
  stripTerminalAnsi,
} from "../lib/terminal-read";

describe("stripTerminalAnsi", () => {
  it("strips CSI colors, OSC titles, and resolves carriage-return overwrites", () => {
    const raw = "\x1b]0;zsh\x07\x1b[32m✓\x1b[0m done\r\nloading 10%\rloading 100%\r\nabc\bd";
    expect(stripTerminalAnsi(raw)).toBe("✓ done\nloading 100%\nabd");
  });
});

describe("redactTerminalSecrets", () => {
  it("redacts full PEM private key blocks including truncated tails", () => {
    const pemHeader = "-----BEGIN " + "OPENSSH PRIVATE KEY-----";
    const pemFooter = "-----END " + "OPENSSH PRIVATE KEY-----";
    const full = `before\n${pemHeader}\nMIIEowIBAAKCAQEAsecretbodyline1\nsecretbodyline2\n${pemFooter}\nafter`;
    const r1 = redactTerminalSecrets(full);
    expect(r1.redactedCount).toBe(1);
    expect(r1.text).toBe("before\n[redacted: Private key]\nafter");
    expect(r1.text).not.toContain("secretbodyline1");

    const truncated = `before\n${pemHeader}\nMIIEowIBAAKCAQEAtruncatedbody`;
    const r2 = redactTerminalSecrets(truncated);
    expect(r2.redactedCount).toBe(1);
    expect(r2.text).toBe("before\n[redacted: Private key]");
    expect(r2.text).not.toContain("truncatedbody");
  });

  it("redacts Bearer tokens, JSON secret fields, labeled 64-hex private keys, and shared secret-guard keys", () => {
    const bearer = "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig";
    const jsonLine = '{"api_key": "super-secret-value-123456", "name": "demo"}';
    const privHex = "0x" + "a1b2c3d4".repeat(8);
    const labeledPriv = `Private Key: ${privHex}`;
    const ghTok = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const combined = [bearer, jsonLine, labeledPriv, `token=${ghTok}`].join("\n");

    const res = redactTerminalSecrets(combined);
    expect(res.redactedCount).toBe(4);
    expect(res.text).toContain("Authorization: Bearer [redacted: Bearer token]");
    expect(res.text).toContain('"api_key": "[redacted: Secret]"');
    expect(res.text).toContain("Private Key: [redacted: Private key]");
    expect(res.text).toContain("[redacted: GitHub token]");
    expect(res.text).not.toContain("payload.sig");
    expect(res.text).not.toContain("super-secret-value-123456");
    expect(res.text).not.toContain(privHex);
    expect(res.text).not.toContain(ghTok);
  });

  it("preserves public 40-hex Ethereum addresses and 40-char git commit SHAs", () => {
    const pubAddr = "0x742d35Cc6634C0532925a3b844Bc454e4438f44e";
    const gitSha = "3c02d9d97ca078ffcb32d6dc4c4e0dba7c056876";
    const input = `Address: ${pubAddr}\ncommit ${gitSha}\n`;
    const res = redactTerminalSecrets(input);
    expect(res.redactedCount).toBe(0);
    expect(res.text).toBe(input);
  });
});

describe("formatTerminalReadResult", () => {
  it("formats empty output cleanly", () => {
    expect(
      formatTerminalReadResult({
        tabLabel: "zsh 1",
        status: "running",
        otherTabs: [],
        rawOutput: "",
      }),
    ).toBe("Terminal zsh 1 (running)\n\n(no output yet)");
  });

  it("caps trailing lines and total characters and notes other tabs and redactions", () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line-${i + 1}`).join("\n");
    const out = formatTerminalReadResult({
      tabLabel: "zsh 1",
      status: "running",
      otherTabs: ["zsh 2"],
      rawOutput: lines,
      lines: 3,
    });
    expect(out).toContain("Terminal zsh 1 (running) — other tabs: zsh 2; showing tail (last 3 lines max)");
    expect(out).toContain("line-8\nline-9\nline-10");
    expect(out).not.toContain("line-7");

    const huge = "x".repeat(MAX_TERMINAL_OUTPUT_CHARS + 500);
    const capped = formatTerminalReadResult({
      tabLabel: "zsh 1",
      status: "exited (code 0)",
      otherTabs: [],
      rawOutput: huge,
    });
    expect(capped).toContain("showing tail");
    expect(capped.length).toBeLessThan(MAX_TERMINAL_OUTPUT_CHARS + 200);
  });
});
