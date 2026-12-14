import { Context, Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";

type Bindings = {
  DB: D1Database;
  AI: Ai;
  ENVIRONMENT: string;
  SESSION_SECRET: string;
  RESEND_API_KEY: string;
  EMAIL_FROM: string;
};

type Variables = {
  user?: { id: string; email: string };
};

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function generateOtpCode(): string {
  // Rejection sampling avoids modulo bias when mapping 32 random bits to six digits.
  const range = 0x100000000;
  const limit = Math.floor(range / 1000000) * 1000000;
  const value = new Uint32Array(1);
  do {
    crypto.getRandomValues(value);
  } while (value[0] >= limit);
  return String(value[0] % 1000000).padStart(6, "0");
}

export async function otpDigest(code: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(code));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function incrementRateLimit(
  db: D1Database,
  key: string,
): Promise<number> {
  const row = await db.prepare(
    `INSERT INTO otp_rate_limits (scope_key, window_started_at, request_count)
     VALUES (?, CURRENT_TIMESTAMP, 1)
     ON CONFLICT(scope_key) DO UPDATE SET
       request_count = CASE
         WHEN otp_rate_limits.window_started_at <= datetime('now', '-15 minutes') THEN 1
         ELSE otp_rate_limits.request_count + 1
       END,
       window_started_at = CASE
         WHEN otp_rate_limits.window_started_at <= datetime('now', '-15 minutes') THEN CURRENT_TIMESTAMP
         ELSE otp_rate_limits.window_started_at
       END
     RETURNING request_count`,
  ).bind(key).first<{ request_count: number }>();
  return row?.request_count ?? Number.MAX_SAFE_INTEGER;
}

export function normalizeChatMessages(
  value: unknown,
): Array<{ role: "user" | "assistant"; content: string }> | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) return null;
  const messages = value.filter(
    (item): item is { role: "user" | "assistant"; content: string } =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as { content?: unknown }).content === "string" &&
      (item as { content: string }).content.length > 0 &&
      (item as { content: string }).content.length <= 12000 &&
      ["user", "assistant"].includes((item as { role?: unknown }).role as string),
  );
  return messages.length > 0 && messages.some((item) => item.role === "user") ? messages : null;
}

function cleanEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function secureCookie(
  c: Context<{ Bindings: Bindings; Variables: Variables }>,
  name: string,
  value: string,
  maxAge: number,
) {
  setCookie(c, name, value, {
    httpOnly: true,
    secure: c.req.url.startsWith("https://"),
    sameSite: "Lax",
    path: "/",
    maxAge,
  });
}

app.use("*", async (c, next) => {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  await next();
});

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    environment: c.env.ENVIRONMENT || "development",
    timestamp: new Date().toISOString(),
  }),
);

app.post("/api/otp/request", async (c) => {
  const body = await c.req.json<{ email?: unknown }>().catch(() => null);
  const email = cleanEmail(body?.email);
  if (!email) return c.json({ error: "A valid email is required" }, 400);
  if (!c.env.RESEND_API_KEY || !c.env.EMAIL_FROM || !c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) {
    return c.json({ error: "Email delivery or OTP security is not configured" }, 503);
  }

  const emailRateKey = await otpDigest(`otp-rate:email:${email}`, c.env.SESSION_SECRET);
  const emailRequests = await incrementRateLimit(c.env.DB, `email:${emailRateKey}`);
  const clientIp = c.req.header("cf-connecting-ip");
  if (clientIp) {
    const ipRateKey = await otpDigest(`otp-rate:ip:${clientIp}`, c.env.SESSION_SECRET);
    const ipRequests = await incrementRateLimit(c.env.DB, `ip:${ipRateKey}`);
    if (ipRequests > 10) {
      return c.json({ error: "Too many OTP requests. Try again later." }, 429);
    }
  }
  if (emailRequests > 3) {
    return c.json({ error: "Too many OTP requests. Try again later." }, 429);
  }

  const code = generateOtpCode();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const otpId = randomId("otp");
  await c.env.DB.prepare(
    "INSERT INTO otp_codes (id, email, code_hash, expires_at) VALUES (?, ?, ?, ?)",
  ).bind(otpId, email, await otpDigest(code, c.env.SESSION_SECRET), expiresAt).run();

  const mail = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${c.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: c.env.EMAIL_FROM,
      to: [email],
      subject: "Your Personal AI Agent sign-in code",
      text: `Your sign-in code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
    }),
  });
  if (!mail.ok) {
    await c.env.DB.prepare("DELETE FROM otp_codes WHERE id = ?").bind(otpId).run();
    return c.json({ error: "Unable to send OTP email. Please try again later." }, 502);
  }
  return c.json({ ok: true, message: "If eligible, a sign-in code has been sent." }, 202);
});

app.post("/api/otp/verify", async (c) => {
  const body = await c.req.json<{ email?: unknown; code?: unknown }>().catch(() => null);
  const email = cleanEmail(body?.email);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!email || !/^\d{6}$/.test(code)) {
    return c.json({ error: "Email and 6-digit OTP are required" }, 400);
  }

  const otp = await c.env.DB.prepare(
    "SELECT id, expires_at, consumed_at, attempt_count FROM otp_codes WHERE email = ? ORDER BY created_at DESC LIMIT 1",
  ).bind(email).first<{ id: string; expires_at: string; consumed_at: string | null; attempt_count: number }>();
  if (!otp || otp.consumed_at || new Date(otp.expires_at).getTime() < Date.now() || otp.attempt_count >= 5) {
    return c.json({ error: "Invalid or expired OTP" }, 401);
  }

  const attempt = await c.env.DB.prepare(
    "UPDATE otp_codes SET attempt_count = attempt_count + 1 WHERE id = ? AND consumed_at IS NULL AND attempt_count < 5 AND julianday(expires_at) > julianday('now')",
  ).bind(otp.id).run();
  if ((attempt.meta?.changes ?? 0) !== 1) {
    return c.json({ error: "Invalid or expired OTP" }, 401);
  }

  if (!c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) {
    return c.json({ error: "OTP security is not configured" }, 503);
  }
  const suppliedHash = await otpDigest(code, c.env.SESSION_SECRET);
  const expected = await c.env.DB.prepare("SELECT code_hash FROM otp_codes WHERE id = ?")
    .bind(otp.id).first<{ code_hash: string }>();
  if (!expected || !constantTimeEqual(suppliedHash, expected.code_hash)) {
    return c.json({ error: "Invalid or expired OTP" }, 401);
  }

  const consumed = await c.env.DB.prepare(
    "UPDATE otp_codes SET consumed_at = CURRENT_TIMESTAMP WHERE id = ? AND consumed_at IS NULL AND attempt_count <= 5",
  ).bind(otp.id).run();
  if ((consumed.meta?.changes ?? 0) !== 1) {
    return c.json({ error: "Invalid or expired OTP" }, 401);
  }

  let user = await c.env.DB.prepare("SELECT id, email FROM users WHERE email = ?")
    .bind(email).first<{ id: string; email: string }>();
  if (!user) {
    const id = randomId("usr");
    await c.env.DB.prepare("INSERT INTO users (id, email) VALUES (?, ?)").bind(id, email).run();
    user = { id, email };
  }

  const sessionId = randomId("ses");
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(sessionId, user.id, new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()).run();
  secureCookie(c, "session", sessionId, 30 * 24 * 60 * 60);
  return c.json({ ok: true, user: { id: user.id, email: user.email } });
});

app.post("/api/logout", async (c) => {
  const sessionId = getCookie(c, "session");
  if (sessionId) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
  deleteCookie(c, "session", { path: "/" });
  return c.json({ ok: true });
});

app.use("/api/*", async (c, next) => {
  if (["/api/health", "/api/otp/request", "/api/otp/verify", "/api/logout"].includes(c.req.path)) {
    await next();
    return;
  }

  const sessionId = getCookie(c, "session");
  if (!sessionId) return c.json({ error: "Authentication required" }, 401);

  const user = await c.env.DB.prepare(
    "SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.id = ? AND julianday(sessions.expires_at) > julianday('now')",
  )
    .bind(sessionId)
    .first<{ id: string; email: string }>();
  if (!user) return c.json({ error: "Session expired" }, 401);

  c.set("user", user);
  await next();
});

app.get("/api/me", (c) => c.json({ user: c.get("user") }));

app.post("/api/workspaces", async (c) => {
  const user = c.get("user");
  if (!user) return c.json({ error: "Authentication required" }, 401);
  const body = await c.req.json<{ name?: unknown }>().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return c.json({ error: "Workspace name is required" }, 400);

  const id = randomId("ws");
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO workspaces (id, name, owner_id) VALUES (?, ?, ?)").bind(id, name, user.id),
    c.env.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')")
      .bind(id, user.id),
  ]);
  return c.json({ workspace: { id, name, role: "owner" } }, 201);
});

app.get("/api/workspaces", async (c) => {
  const user = c.get("user");
  if (!user) return c.json({ error: "Authentication required" }, 401);
  const result = await c.env.DB.prepare(
    "SELECT workspaces.id, workspaces.name, workspace_members.role FROM workspace_members JOIN workspaces ON workspaces.id = workspace_members.workspace_id WHERE workspace_members.user_id = ? ORDER BY workspaces.created_at DESC",
  )
    .bind(user.id)
    .all();
  return c.json({ workspaces: result.results });
});

async function workspaceFor(
  c: Context<{ Bindings: Bindings; Variables: Variables }>,
  workspaceId: string,
) {
  const user = c.get("user");
  return c.env.DB.prepare(
    "SELECT workspaces.id, workspaces.name, workspace_members.role FROM workspace_members JOIN workspaces ON workspaces.id = workspace_members.workspace_id WHERE workspaces.id = ? AND workspace_members.user_id = ?",
  )
    .bind(workspaceId, user?.id)
    .first();
}

app.get("/api/workspaces/:workspaceId/orders", async (c) => {
  const workspace = await workspaceFor(c, c.req.param("workspaceId"));
  if (!workspace) return c.json({ error: "Workspace not found or access denied" }, 404);
  const result = await c.env.DB.prepare(
    "SELECT id, customer_name, status, total, created_at FROM orders WHERE workspace_id = ? ORDER BY created_at DESC",
  )
    .bind(workspace.id)
    .all();
  return c.json({ orders: result.results });
});

app.post("/api/workspaces/:workspaceId/orders", async (c) => {
  const workspace = await workspaceFor(c, c.req.param("workspaceId"));
  if (!workspace) return c.json({ error: "Workspace not found or access denied" }, 404);
  const body = await c.req.json<{ customerName?: unknown; total?: unknown }>().catch(() => null);
  const customerName = typeof body?.customerName === "string" ? body.customerName.trim() : "";
  const total =
    typeof body?.total === "number" && Number.isInteger(body.total) && body.total >= 0
      ? body.total
      : null;
  if (!customerName || total === null) return c.json({ error: "customerName and non-negative integer total are required" }, 400);

  const id = randomId("ord");
  await c.env.DB.prepare(
    "INSERT INTO orders (id, workspace_id, customer_name, total) VALUES (?, ?, ?, ?)",
  )
    .bind(id, workspace.id, customerName, total)
    .run();
  return c.json({ order: { id, customerName, status: "pending", total } }, 201);
});

app.post("/api/chat", async (c) => {
  if (!c.env.AI) return c.json({ error: "AI binding is not configured" }, 503);
  const body = await c.req.json<{ messages?: unknown }>().catch(() => null);
  const messages = normalizeChatMessages(body?.messages);
  if (!messages) {
    return c.json({ error: "Valid user messages are required (maximum 50 messages; 12,000 characters each)" }, 400);
  }

  const result = await c.env.AI.run("@cf/openai/gpt-oss-20b", { messages });
  return c.json({ result });
});

app.get("*", (c) =>
  c.html(`<!doctype html>
  <html lang="en">
    <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Gpt Personal AI Agent</title></head>
    <body><main><h1>Gpt Personal AI Agent</h1><p>API health: <a href="/api/health">/api/health</a></p></main></body>
  </html>`),
);

export default app;
