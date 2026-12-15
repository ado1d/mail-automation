import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { generateKey, openSecret, sealSecret } from "./crypto";

const key = randomBytes(32).toString("base64");
const otherKey = randomBytes(32).toString("base64");

describe("sealSecret / openSecret", () => {
  it("round-trips a refresh token unchanged", () => {
    const token = "1//0gAbCdEf_injected-refresh-token_value";
    expect(openSecret(sealSecret(token, key), key)).toBe(token);
  });

  it("round-trips an empty string", () => {
    expect(openSecret(sealSecret("", key), key)).toBe("");
  });

  it("produces a different ciphertext for the same plaintext", () => {
    const a = sealSecret("same", key);
    const b = sealSecret("same", key);
    expect(a).not.toBe(b);
  });

  it("rejects a different key", () => {
    const sealed = sealSecret("secret", key);
    expect(() => openSecret(sealed, otherKey)).toThrow(/decrypt/i);
  });

  it("rejects tampered ciphertext", () => {
    const sealed = sealSecret("secret", key);
    const parts = sealed.split(".");
    const raw = Buffer.from(parts[3], "base64");
    raw[0] ^= 0xff;
    parts[3] = raw.toString("base64");
    expect(() => openSecret(parts.join("."), key)).toThrow(/decrypt/i);
  });

  it("rejects malformed input", () => {
    expect(() => openSecret("not-a-sealed-value", key)).toThrow(/format/i);
  });

  it("rejects a key that is not 32 bytes", () => {
    expect(() => sealSecret("x", randomBytes(16).toString("base64"))).toThrow(/32 bytes/i);
  });
});

describe("generateKey", () => {
  it("returns a 32-byte base64 key", () => {
    const generated = Buffer.from(generateKey(), "base64");
    expect(generated).toHaveLength(32);
  });
});
