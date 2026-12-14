import { Context, Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";

type Bindings = {
  DB: D1Database;
  AI: Ai;
  ENVIRONMENT: string;
  SESSION_SECRET: string;
  ENABLE_DEV_OTP: string;
};

type Variables = {
  user?: { id: string; email: string };
};

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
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

  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await c.env.DB.prepare(
    "INSERT INTO otp_codes (id, email, code_hash, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(randomId("otp"), email, await sha256(code), expiresAt)
    .run();

  // Production must provide an email provider. Staging-only response avoids exposing OTP in production.
  const response: Record<string, unknown> = {
    ok: true,
    message: "If the email is registered or eligible, an OTP has been sent.",
  };
  if (c.env.ENVIRONMENT === "staging" && c.env.ENABLE_DEV_OTP === "true") {
    response.devOtp = code;
  }
  return c.json(response, 202);
});

app.post("/api/otp/verify", async (c) => {
  const body = await c.req.json<{ email?: unknown; code?: unknown }>().catch(() => null);
  const email = cleanEmail(body?.email);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!email || !/^\d{6}$/.test(code)) return c.json({ error: "Email and 6-digit OTP are required" }, 400);

  const codeHash = await sha256(code);
  const otp = await c.env.DB.prepare(
    "SELECT id, expires_at, consumed_at FROM otp_codes WHERE email = ? AND code_hash = ? ORDER BY created_at DESC LIMIT 1",
  )
    .bind(email, codeHash)
    .first<{ id: string; expires_at: string; consumed_at: string | null }>();

  if (!otp || otp.consumed_at || new Date(otp.expires_at).getTime() < Date.now()) {
    return c.json({ error: "Invalid or expired OTP" }, 401);
  }

  await c.env.DB.prepare("UPDATE otp_codes SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?")
    .bind(otp.id)
    .run();

  let user = await c.env.DB.prepare("SELECT id, email FROM users WHERE email = ?")
    .bind(email)
    .first<{ id: string; email: string }>();
  if (!user) {
    const id = randomId("usr");
    await c.env.DB.prepare("INSERT INTO users (id, email) VALUES (?, ?)").bind(id, email).run();
    user = { id, email };
  }

  const sessionId = randomId("ses");
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(sessionId, user.id, new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString())
    .run();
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
    "SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.id = ? AND sessions.expires_at > CURRENT_TIMESTAMP",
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
  if (!Array.isArray(body?.messages) || body.messages.length === 0) {
    return c.json({ error: "messages array is required" }, 400);
  }
  const messages = body.messages.filter(
    (item): item is { role: "system" | "user" | "assistant"; content: string } =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as { content?: unknown }).content === "string" &&
      ["system", "user", "assistant"].includes((item as { role?: unknown }).role as string),
  );
  if (!messages.length) return c.json({ error: "No valid messages provided" }, 400);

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
