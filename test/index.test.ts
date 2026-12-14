import { describe, expect, it } from "vitest";
import app, { generateOtpCode, otpDigest } from "../src/index";

describe("OTP security helpers", () => {
  it("generates six-digit OTP codes, including leading zeroes", () => {
    for (let index = 0; index < 100; index += 1) {
      expect(generateOtpCode()).toMatch(/^\\d{6}$/);
    }
  });

  it("uses a keyed HMAC digest that changes with the secret", async () => {
    const digest = await otpDigest("012345", "a-long-test-secret-that-is-at-least-32-chars");
    const sameDigest = await otpDigest("012345", "a-long-test-secret-that-is-at-least-32-chars");
    const otherSecretDigest = await otpDigest("012345", "a-different-test-secret-that-is-also-long-32");
    expect(digest).toBe(sameDigest);
    expect(digest).not.toBe(otherSecretDigest);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("Gpt API", () => {
  it("returns health status", async () => {
    const response = await app.request("/api/health", {}, {
      ENVIRONMENT: "staging",
      DB: {} as D1Database,
      AI: {} as Ai,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, environment: "staging" });
  });

  it("rejects invalid OTP requests", async () => {
    const response = await app.request(
      "/api/otp/request",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "invalid" }) },
      { ENVIRONMENT: "staging", DB: {} as D1Database, AI: {} as Ai },
    );
    expect(response.status).toBe(400);
  });

  it("requires authentication for protected routes", async () => {
    const response = await app.request("/api/me", {}, {
      ENVIRONMENT: "staging",
      DB: {} as D1Database,
      AI: {} as Ai,
    });
    expect(response.status).toBe(401);
  });
});
