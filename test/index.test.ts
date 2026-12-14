import { describe, expect, it } from "vitest";
import app from "../src/index";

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
