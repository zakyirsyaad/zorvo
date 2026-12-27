import { describe, expect, it } from "vitest";
import { entropyBitsPerChar, findSecretSpans } from "../lib/secret-guard";

const AWS = ["AKIA", "IOSFODNN7EXAMPL", "E"].join("");
const RSA_HEADER = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
const PRIVATE_HEADER = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
const PRIVATE_END = ["-----END", "PRIVATE KEY-----"].join(" ");
const GITHUB = `ghp_${"a".repeat(36)}`;
const GITHUB_PAT = `github_pat_${"b".repeat(30)}`;
const OPENAI = `sk-proj-${"c".repeat(30)}`;
const ANTHROPIC = `sk-ant-api03-${"d".repeat(24)}`;
const SLACK = `xoxb-${"1".repeat(12)}`;
const GENERIC_SK = `sk-${"Q7m2Lp9Rt4Vw8KxN3b6Yc1D"}`;

describe("findSecretSpans", () => {
  it("finds every supported kind", () => {
    const text = [
      RSA_HEADER,
      AWS,
      GITHUB,
      GITHUB_PAT,
      OPENAI,
      ANTHROPIC,
      SLACK,
    ].join("\n");

    expect(findSecretSpans(text).map((match) => match.kind)).toEqual([
      "Private key",
      "AWS access key",
      "GitHub token",
      "GitHub token",
      "API key",
      "API key",
      "Slack token",
    ]);
  });

  it("spans exactly the secret, wherever it sits in the text", () => {
    const text = `ordinary\n${AWS}\n`;
    const [span, ...rest] = findSecretSpans(text);

    expect(rest).toEqual([]);
    expect(text.slice(span.start, span.end)).toBe(AWS);
  });

  it("detects a high-entropy .env assignment and names its kind", () => {
    const text = "DATABASE_PASSWORD=Zx9Qm2Lp7Rt4Vw8K\napi_token=Zx9Qm2Lp7Rt4Vw8K\n";

    expect(findSecretSpans(text).map((match) => match.kind)).toEqual(["Password", "Token"]);
  });

  it("keeps a low-entropy .env value out", () => {
    expect(findSecretSpans("API_KEY=aaaaaaaaaaaaaaaa")).toEqual([]);
    expect(entropyBitsPerChar("aaaaaaaaaaaaaaaa")).toBe(0);
  });

  it("finds bare TOKEN, PASSWORD and SECRET assignments", () => {
    const text = "TOKEN=Zx9Qm2Lp7Rt4Vw8K\nPASSWORD=Zx9Qm2Lp7Rt4Vw8K\nSECRET=Zx9Qm2Lp7Rt4Vw8K";

    expect(findSecretSpans(text).map((match) => match.kind)).toEqual(["Token", "Password", "Secret"]);
  });

  it("keeps values that name where a secret comes from out", () => {
    const text = [
      "SECRET_KEY = os.environ.get('SECRET_KEY')",
      "API_TOKEN=${API_TOKEN}",
      "PASSWORD=process.env.PASSWORD",
    ].join("\n");

    expect(findSecretSpans(text)).toEqual([]);
  });

  it("keeps function-call references out but still catches a dollar-prefixed password", () => {
    const references = [
      'PASSWORD=getenv("PASSWORD")',
      'SECRET=env("SECRET_VALUE")',
      'TOKEN=request.form["token"]',
      "API_KEY=$ENVIRONMENT_API_KEY",
      "PASSWORD=${DATABASE_PASSWORD}",
    ].join("\n");
    expect(findSecretSpans(references)).toEqual([]);

    expect(findSecretSpans("PASSWORD=$uP3rS3cretV4lueXyZ").map((match) => match.kind)).toEqual([
      "Password",
    ]);
  });

  it("takes a long ghs_ token and a PGP private-key block", () => {
    const ghs = `ghs_${"a".repeat(40)}`;
    const pgp = ["-----BEGIN", "PGP PRIVATE KEY BLOCK-----"].join(" ");

    expect(findSecretSpans(`${ghs}\n${pgp}`).map((match) => match.kind)).toEqual([
      "GitHub token",
      "Private key",
    ]);
    expect(findSecretSpans(pgp)[0]).toMatchObject({ start: 0, end: pgp.length });
  });

  it("takes a random sk- key but not the sk-learn and sk-cube words", () => {
    expect(findSecretSpans(GENERIC_SK).map((match) => match.kind)).toEqual(["API key"]);
    expect(findSecretSpans("sk-learn-for-python-tutorial")).toEqual([]);
    expect(findSecretSpans("sk-cube-grid-animation")).toEqual([]);
  });

  it("does not report ordinary code, UUIDs, hashes, prose or lockfile integrity strings", () => {
    const ordinary = [
      "const token = process.env.API_TOKEN;",
      "export const key = await readSecret();",
      "const id = '123e4567-e89b-12d3-a456-426614174000';",
      "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
      "Use sk- to refer to the skill in prose.",
      "dependencies:",
      "  integrity: sha512-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH",
      "sk-learn is a Python package.",
    ].join("\n");

    expect(findSecretSpans(ordinary)).toEqual([]);
  });

  it("does not report a token-like prefix when it is shorter than the real shape", () => {
    expect(findSecretSpans("sk-short")).toEqual([]);
    expect(findSecretSpans("AKIA1234")).toEqual([]);
    expect(findSecretSpans("ghp_short")).toEqual([]);
    expect(findSecretSpans("xoxb-short")).toEqual([]);
  });

  it("reports an AWS key in a .env line once, as the specific key", () => {
    const matches = findSecretSpans(`AWS_ACCESS_KEY_ID=${AWS}`);

    expect(matches).toHaveLength(1);
    expect(matches[0].kind).toBe("AWS access key");
  });

  it("keeps the private-key span to its header, never the key body", () => {
    const matches = findSecretSpans(`${PRIVATE_HEADER}\nMIIBOgIBAAJBAK\n${PRIVATE_END}`);

    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ start: 0, end: PRIVATE_HEADER.length });
  });
});