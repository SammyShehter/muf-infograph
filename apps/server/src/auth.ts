import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Store } from "./store.js";
import { Problem } from "./store.js";
export function credentials() {
  const production = process.env.NODE_ENV === "production";
  if (production && (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET))
    throw Error("Production requires ADMIN_PASSWORD and SESSION_SECRET");
  return {
    production,
    password: process.env.ADMIN_PASSWORD || "admin",
    secret: process.env.SESSION_SECRET || randomBytes(32).toString("hex"),
  };
}
export function auth(app: FastifyInstance, config: ReturnType<typeof credentials>, store: Store) {
  const key = "muf_session",
    maxAge = 30 * 86400;
  const options = {
    path: "/",
    httpOnly: true,
    secure: config.production,
    sameSite: "lax" as const,
  };
  const purge = () =>
    store.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  purge();
  const timer = setInterval(purge, 3600000).unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
  function valid(value?: string) {
    if (!value) return null;
    const token = app.unsignCookie(value);
    return token.valid &&
      store.db
        .prepare("SELECT 1 FROM sessions WHERE id=? AND expires_at>?")
        .get(token.value, Date.now())
      ? token.value
      : null;
  }
  app.decorateRequest("sessionId", null);
  app.addHook("onRequest", async (req) => {
    req.sessionId = valid(req.cookies[key]);
  });
  const digest = (s: string) => createHash("sha256").update(s).digest();
  app.post(
    "/api/auth/login",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    (req, reply) => {
      const { password } = z.object({ password: z.string() }).parse(req.body);
      if (!timingSafeEqual(digest(password), digest(config.password)))
        throw new Problem(401, "UNAUTHORIZED", "Неверный пароль");
      const id = randomBytes(32).toString("base64url");
      const now = Date.now();
      store.db
        .prepare("INSERT INTO sessions(id,created_at,expires_at) VALUES(?,?,?)")
        .run(id, now, now + maxAge * 1000);
      return reply.setCookie(key, id, { ...options, signed: true, maxAge }).send({ admin: true });
    },
  );
  app.get("/api/auth/me", (req) => ({ admin: !!req.sessionId }));
  app.post("/api/auth/logout", (req, reply) => {
    if (req.sessionId) {
      store.db.prepare("DELETE FROM sessions WHERE id=?").run(req.sessionId);
    }
    return reply.clearCookie(key, options).code(204).send();
  });
  return valid;
}

declare module "fastify" {
  interface FastifyRequest {
    sessionId: string | null;
  }
}
