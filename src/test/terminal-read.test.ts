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

  // What `zsh -f -i` writes in a 60 column window before each prompt ("mac% "), then around an entered line.
  const zshPrompt = `\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m${" ".repeat(59)}\r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[Jmac% \x1b[K\x1b[?2004h`;
  const zshEnter = "\x1b[?2004l\r\r\n";

  it("keeps the commands typed in zsh and output with its own CRLF", () => {
    const raw = [
      `${zshPrompt}e\becho hi${zshEnter}hi\r\n`,
      `${zshPrompt}c\bcurl -I localhost${zshEnter}HTTP/2 200\r\r\ncontent-type: text/html\r\r\n\r\r\n`,
      `${zshPrompt}e\becjo\b \b\b \bho edited${zshEnter}edited\r\n`,
    ].join("");
    expect(stripTerminalAnsi(raw)).toBe(
      "mac% echo hi\nhi\nmac% curl -I localhost\nHTTP/2 200\ncontent-type: text/html\n\nmac% echo edited\nedited\n",
    );
  });

  it("keeps a progress line that ends in a carriage return, and shows one redrawn after an erase", () => {
    expect(stripTerminalAnsi("Downloading 40%\rDownloading 45%\r")).toBe("Downloading 45%");
    expect(stripTerminalAnsi("Downloading 100%\r\x1b[KDone\r\n")).toBe("Done\n");
  });

  it("joins the rows of a zsh command longer than the window", () => {
    const raw = `${zshPrompt}e\becho one two three four five six seven eight nine ten e \r\x1b[Kl\rleven twelve thirteen${zshEnter}`;
    expect(stripTerminalAnsi(raw)).toBe("mac% echo one two three four five six seven eight nine ten eleven twelve thirteen\n");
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

  it("redacts a secret assigned on a command line, after a prompt or before a command", () => {
    const value = "whsec_FAKE8fJq2Zx7Lm1Vt9";
    for (const line of [
      `bash-3.2$ export STRIPE_WEBHOOK_SECRET=${value}`,
      `mac% export STRIPE_WEBHOOK_SECRET="${value}"`,
      `mac% STRIPE_WEBHOOK_SECRET='${value}' pnpm dev`,
      `mac% cd api;STRIPE_WEBHOOK_SECRET=${value} pnpm dev`,
      `mac% curl "localhost:3000/hook?a=1&token=${value}"`,
      `mac% docker run -e API_KEY=${value} app`,
      `mac% deploy --password=${value}`,
      "mac% export PGPASSWORD=hunter2FAKE",
    ]) {
      const res = redactTerminalSecrets(line);
      expect(res.redactedCount, line).toBe(1);
      expect(res.text).toContain("[redacted: Secret]");
      expect(res.text).not.toContain(value);
      expect(res.text).not.toContain("hunter2FAKE");
    }
  });

  it("redacts the password inside a connection URL", () => {
    const res = redactTerminalSecrets(
      "mac% export DATABASE_URL=postgres://app:FAKEpw8f@Jq2@db.example.com/app\nredis://:FAKEpw@cache:6379",
    );
    expect(res.text).toBe(
      "mac% export DATABASE_URL=postgres://app:[redacted: Password]@db.example.com/app\nredis://:[redacted: Password]@cache:6379",
    );
  });

  it("leaves ordinary assignments, references and URLs alone", () => {
    const input = [
      "mac% export API_KEY=$STRIPE_LIVE_KEY",
      "mac% export GITHUB_TOKEN=$(security find-generic-password -s gh -w)",
      '<Row key="conversation-list" />',
      "const token = getToken(session)",
      "tokens.map(token=>describe(token))",
      "MAX_TOKEN=4096",
      "http://localhost:5173/@vite/client",
      "ssh://git@github.com:22/zorvo",
      '{"api":"http://a:80","email":"me@example.com"}',
    ].join("\n");
    expect(redactTerminalSecrets(input)).toEqual({ text: input, redactedCount: 0 });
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
  it("never shows the rest of a secret that ran over the window's edge", () => {
    const first = "whsec_FAKE8fJq2Zx7Lm1Vt9Qr";
    const rest = "4Bn6Kd3Hs5Gp0Wy8Tc2XeAa1Bb2";
    const read = (rawOutput: string) =>
      formatTerminalReadResult({ tabLabel: "zsh", status: "running", otherTabs: [], rawOutput });
    // As recorded in a 60 column window: zsh, bash, and bash drawing a recalled command again.
    for (const raw of [
      `mac% \x1b[K\x1b[?2004he\bexport STRIPE_WEBHOOK_SECRET=${first} \r\x1b[K4\r${rest}\x1b[?2004l\r\r\n`,
      `mac$ export STRIPE_WEBHOOK_SECRET=${first} \r${rest}\r\n`,
      `mac$ export STRIPE_WEBHOOK_SECRET=${first}4\r${rest}\r\n`,
    ]) {
      expect(read(raw)).toMatch(/mac[%$] export STRIPE_WEBHOOK_SECRET=\[redacted: Secret\]$/);
    }
    // The name itself is cut by the edge, so the second row alone does not name a secret.
    const split = read("mac$ echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaa; export DB_PASSWO \rRD=hunter2FAKE8fJq\r\n");
    expect(split).toContain("export DB_PASSWORD=[redacted: Secret]");
    expect(split).not.toContain("hunter2FAKE");
  });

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
