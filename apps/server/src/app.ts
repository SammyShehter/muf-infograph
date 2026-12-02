import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import staticFiles from "@fastify/static";
import {
  type Ack,
  base,
  emptyRoom,
  events,
  ROOM_COUNT,
  roomWrite,
  update,
  watch,
} from "@muf/shared";
import Fastify from "fastify";
import { Server } from "socket.io";
import { z } from "zod";
import { auth, credentials } from "./auth.js";
import { maxImage } from "./media.js";
import { originPolicy, proxyTrust } from "./origin.js";
import { playerRoutes } from "./players.js";
import { Conflict, Problem, Store } from "./store.js";
export async function createApp(
  dir = process.env.DATA_DIR || "./data",
  logging = true,
  web = fileURLToPath(new URL("../../web/dist/", import.meta.url)),
) {
  const config = credentials();
  const count = z.coerce
    .number()
    .int()
    .positive()
    .parse(process.env.ROOM_COUNT ?? ROOM_COUNT);
  const store = new Store(resolve(dir), count);
  const trustProxy = proxyTrust();
  const app = Fastify({ logger: logging, trustProxy });
  if (!config.production && !process.env.ADMIN_PASSWORD)
    app.log.warn("WARNING: Using the default development operator password");
  await app.register(cookie, { secret: config.secret });
  await app.register(multipart, {
    limits: { fileSize: maxImage, files: 1, fields: 2, parts: 3, fieldSize: 1024 },
  });
  await app.register(rateLimit, { global: false });
  const acceptsOrigin = originPolicy(trustProxy);
  const io = new Server(app.server);
  io.engine.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.url?.split("?")[0] !== "/socket.io/") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Не найдено" } }));
    } else if (!acceptsOrigin(req)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ error: { code: "FORBIDDEN", message: "Источник запроса запрещён" } }),
      );
    } else next();
  });
  const valid = auth(app, config, store);
  const denied = () => new Problem(401, "UNAUTHORIZED", "Требуется вход");
  app.addHook("onRequest", async (req) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    if (!acceptsOrigin(req.raw)) throw new Problem(403, "FORBIDDEN", "Источник запроса запрещён");
    if (
      req.routeOptions.url?.startsWith("/api/") &&
      req.routeOptions.url !== "/api/auth/login" &&
      req.routeOptions.url !== "/api/auth/logout" &&
      !req.sessionId
    )
      throw denied();
  });
  app.setErrorHandler((e: Error & { code?: string; statusCode?: number }, _req, reply) => {
    let status = e.statusCode ?? 500,
      message = "Ошибка сервера",
      code = e.code ?? "INTERNAL";
    if (e instanceof z.ZodError) {
      status = 400;
      code = "INVALID_INPUT";
    }
    if (code === "SQLITE_CONSTRAINT_UNIQUE") {
      status = 409;
      message = "Игрок с таким именем уже существует";
    } else if (e instanceof Problem) message = e.message;
    else if (status === 413) {
      message = "Превышен допустимый размер загрузки";
    } else if (status === 429) message = "Слишком много попыток входа";
    else if (status < 500) message = "Некорректный запрос";
    else app.log.error({ code }, "Request failed");
    return reply
      .code(status)
      .send({ error: { code, message }, ...(e instanceof Conflict && { state: e.state }) });
  });
  const roomId = (value: unknown) => {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1 || id > count || String(id) !== String(value))
      throw new Problem(404, "NOT_FOUND", "Стол не найден");
    return id;
  };
  const broadcast = (id: number) => {
    const state = store.resolve(id);
    io.to(`room:${id}`).emit(events.state, state);
    return state;
  };
  function save(id: number, data: unknown) {
    const { seats, baseVersion } = roomWrite.parse(data);
    store.save(id, seats, baseVersion);
    return broadcast(id);
  }
  io.on("connection", (socket) => {
    const token = app.parseCookie(socket.request.headers.cookie ?? "").muf_session;
    const handle =
      (fn: (data: unknown) => void) =>
      (...args: unknown[]) => {
        const ack = typeof args.at(-1) === "function" ? args.pop() : undefined;
        let result: Ack;
        try {
          if (args.length !== 1) throw new Problem(400, "INVALID_PAYLOAD", "Некорректный запрос");
          fn(args[0]);
          result = { ok: true };
        } catch (e) {
          result =
            e instanceof Conflict
              ? { ok: false, error: { code: "CONFLICT" }, state: e.state }
              : { ok: false, error: e instanceof Problem ? e.message : "Некорректный запрос" };
        }
        if (typeof ack === "function") ack(result);
      };
    socket.on(
      events.watch,
      handle((data) => {
        const id = roomId(watch.parse(data).roomId);
        for (const key of socket.rooms) if (key.startsWith("room:")) socket.leave(key);
        socket.join(`room:${id}`);
        socket.emit(events.state, store.resolve(id));
      }),
    );
    socket.on(
      events.update,
      handle((data) => {
        if (!valid(token)) throw denied();
        const msg = update.parse(data);
        save(roomId(msg.roomId), msg);
      }),
    );
  });
  app.get("/api/health", () => ({ ok: true }));
  playerRoutes(app, store, (ids) => {
    io.emit(events.players);
    for (const id of ids) if (id <= count) broadcast(id);
  });
  app.get("/api/rooms", () =>
    store
      .rows()
      .filter((r) => r.id <= count)
      .map((r) => ({
        id: r.id,
        updatedAt: r.updated_at,
        seatsFilled: store.seats(r).filter((s) => s.playerCode).length,
      })),
  );
  type Route = { Params: { id: string } };
  app.get<Route>("/api/rooms/:id", (req) => store.resolve(roomId(req.params.id)));
  app.put<Route>("/api/rooms/:id", (req) => save(roomId(req.params.id), req.body));
  app.post<Route>("/api/rooms/:id/reset", (req) =>
    save(roomId(req.params.id), { ...base.parse(req.body), seats: emptyRoom() }),
  );
  await app.register(staticFiles, {
    root: store.media,
    prefix: "/media/",
    immutable: true,
    maxAge: "1y",
  });
  if (existsSync(web))
    await app.register(staticFiles, { root: web, decorateReply: false, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (
      req.method === "GET" &&
      !/^\/(api|media|socket\.io)(\/|\?|$)/.test(req.url) &&
      existsSync(web)
    )
      return reply.sendFile("index.html", web, { immutable: false, maxAge: 0 });
    return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Не найдено" } });
  });
  app.addHook("preClose", async () => {
    await io.close();
  });
  app.addHook("onClose", async () => {
    store.db.close();
  });
  return app;
}
