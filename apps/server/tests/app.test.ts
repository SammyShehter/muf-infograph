import { execFileSync } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ack, emptyRoom, events, type Snapshot } from "@muf/shared";
import Database from "better-sqlite3";
import sharp from "sharp";
import { io, type Socket } from "socket.io-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";

let app: Awaited<ReturnType<typeof createApp>>, dir: string, cookie: string;
let sockets: Socket[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "muf-test-"));
  vi.stubEnv("ADMIN_PASSWORD", "test-operator");
  vi.stubEnv("ROOM_COUNT", "8");
  app = await createApp(dir, false);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { password: "test-operator" },
  });
  expect(login.statusCode).toBe(200);
  cookie = `${login.cookies[0].name}=${login.cookies[0].value}`;
});
afterEach(async () => {
  for (const socket of sockets) socket.disconnect();
  sockets = [];
  await app.close();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
it("checks the session, guards writes, and rejects a wrong password", async () => {
  expect((await app.inject("/api/health")).json()).toEqual({ ok: true });
  expect((await app.inject({ url: "/api/auth/me", headers: { cookie } })).json()).toEqual({
    admin: true,
  });
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { password: "incorrect" },
      })
    ).statusCode,
  ).toBe(401);
  for (const [method, url] of [
    ["POST", "/api/players"],
    ["PATCH", "/api/players/000001"],
    ["DELETE", "/api/players/000001"],
    ["PUT", "/api/rooms/1"],
    ["POST", "/api/rooms/1/reset"],
  ] as const)
    expect((await app.inject({ method, url })).statusCode).toBe(401);
  expect((await app.inject("/api/rooms/9")).statusCode).toBe(404);
});
async function upload(method: "POST" | "PATCH", url: string, form: FormData) {
  const req = new Request("http://local", { method, body: form });
  return app.inject({
    method,
    url,
    headers: { cookie, "content-type": req.headers.get("content-type") ?? "" },
    payload: Buffer.from(await req.arrayBuffer()),
  });
}
it("creates, replaces, removes photos and clears seats on delete", async () => {
  const form = new FormData();
  form.set("name", " Alice ");
  const bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#aaa" } })
    .png()
    .toBuffer();
  form.set("image", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "x.png");
  const res = await upload("POST", "/api/players", form);
  expect(res.statusCode).toBe(201);
  const p = res.json(),
    path = `/api/players/${p.code}`;
  expect(p.name).toBe("Alice");
  expect(await sharp(join(dir, p.imageUrl)).metadata()).toMatchObject({
    width: 400,
    height: 400,
    format: "webp",
  });
  expect((await app.inject(p.imageUrl)).headers["cache-control"]).toContain("immutable");
  form.set("name", "alice");
  expect((await upload("POST", "/api/players", form)).statusCode).toBe(409);
  const seats = emptyRoom();
  seats[0].playerCode = p.code;
  await app.inject({
    method: "PUT",
    url: "/api/rooms/1",
    headers: { cookie },
    payload: { seats, baseVersion: 0 },
  });
  form.set("name", "Борис");
  const other = await sharp(bytes).negate().png().toBuffer();
  form.set("image", new Blob([new Uint8Array(other)], { type: "image/png" }), "y.png");
  const edit = await upload("PATCH", path, form);
  expect(edit.statusCode).toBe(200);
  await expect(access(join(dir, p.imageUrl))).rejects.toThrow();
  expect((await app.inject("/api/rooms/1")).json().seats[0].player.name).toBe("Борис");
  form.delete("image");
  form.set("removeImage", "true");
  expect((await upload("PATCH", path, form)).json().imageUrl).toBeNull();
  await expect(access(join(dir, edit.json().imageUrl))).rejects.toThrow();
  form.delete("removeImage");
  form.set("image", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "p.png");
  const attached = (await upload("PATCH", path, form)).json();
  const watcher = await connect(await app.listen({ host: "127.0.0.1", port: 0 }));
  expect((await watchRoom(watcher, 1)).seats[0].player?.imageUrl).toBe(attached.imageUrl);
  const changed = new Promise<void>((r) => watcher.once(events.players, r));
  const cleared = new Promise<Snapshot>((r) => watcher.once(events.state, r));
  expect((await app.inject({ method: "DELETE", url: path, headers: { cookie } })).statusCode).toBe(
    204,
  );
  await changed;
  await expect(access(join(dir, attached.imageUrl))).rejects.toThrow();
  expect((await cleared).seats[0]).toEqual({
    ...emptyRoom()[0],
    player: null,
  });
});
it("rejects corrupt images, oversized files and URL fields", async () => {
  const f = new FormData();
  f.set("name", "Иван");
  f.set("image", "/bad");
  expect((await upload("POST", "/api/players", f)).statusCode).toBe(400);
  f.set("image", new Blob(["broken"], { type: "image/png" }), "x.png");
  expect((await upload("POST", "/api/players", f)).statusCode).toBe(400);
  f.set("image", new Blob([new Uint8Array(8 * 1024 * 1024 + 1)], { type: "image/png" }), "x.png");
  expect((await upload("POST", "/api/players", f)).statusCode).toBe(413);
});
async function connect(url: string, admin = false) {
  const socket = io(url, {
    forceNew: true,
    reconnectionDelay: 50,
    extraHeaders: admin ? { cookie } : {},
    transports: ["websocket"],
  });
  sockets.push(socket);
  await new Promise<void>((r) => socket.once("connect", r));
  return socket;
}
async function watchRoom(s: Socket, id: number) {
  const next = new Promise<Snapshot>((r) => s.once(events.state, r));
  s.emit(events.watch, { roomId: id });
  return next;
}

it("scopes broadcasts, validates socket writes, and persists the version across restarts", async () => {
  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  const a = await connect(url),
    b = await connect(url, true);
  expect((await watchRoom(a, 1)).version).toBe(0);
  await watchRoom(b, 2);
  const other = vi.fn();
  b.on(events.state, other);
  const next = new Promise<Snapshot>((r) => a.once(events.state, r));
  const seats = emptyRoom();
  seats[0].revealed = true;
  await app.inject({
    method: "PUT",
    url: "/api/rooms/1",
    headers: { cookie },
    payload: { seats, baseVersion: 0 },
  });
  expect(await next).toMatchObject({ roomId: 1, version: 1 });
  const ack = (s: Socket, event: string, payload: unknown): Promise<Ack> =>
    s.timeout(1000).emitWithAck(event, payload);
  expect((await ack(a, events.update, { roomId: 1, baseVersion: 1, seats })).ok).toBe(false);
  expect((await ack(b, events.update, { roomId: 1, seats: [] })).ok).toBe(false);
  expect((await ack(b, events.watch, { roomId: -1 })).ok).toBe(false);
  expect((await ack(b, events.update, { roomId: 1, baseVersion: 1, seats })).ok).toBe(true);
  expect(await b.timeout(1000).emitWithAck(events.watch)).toMatchObject({ ok: false });
  expect(other).not.toHaveBeenCalled();
  const current = (await app.inject("/api/rooms/1")).json();
  const stale = { baseVersion: 1, seats: emptyRoom() };
  const conflict = { error: { code: "CONFLICT" }, state: current };
  expect(await ack(b, events.update, { roomId: 1, ...stale })).toMatchObject({
    ok: false,
    ...conflict,
  });
  for (const [method, path] of [
    ["PUT", ""],
    ["POST", "/reset"],
  ] as const) {
    const res = await app.inject({
      method,
      url: `/api/rooms/1${path}`,
      headers: { cookie },
      payload: stale,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject(conflict);
  }
  a.on("connect", () => a.emit(events.watch, { roomId: 1 }));
  const rejoined = new Promise<Snapshot>((r) => a.once(events.state, r));
  await app.close();
  app = await createApp(dir, false);
  await app.listen({ host: "127.0.0.1", port: Number(new URL(url).port) });
  expect(await rejoined).toMatchObject({ version: 2 });
  const refreshed = new Promise<Snapshot>((r) => a.once(events.state, r));
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { password: "test-operator" },
  });
  const reset = await app.inject({
    method: "POST",
    url: "/api/rooms/1/reset",
    headers: { cookie: `muf_session=${login.cookies[0].value}` },
    payload: { baseVersion: 2 },
  });
  expect(reset.statusCode).toBe(200);
  expect(await refreshed).toEqual(reset.json());
  expect(current).toMatchObject({
    version: 2,
    seats: seats.map((s) => ({ ...s, player: null })),
  });
});

it("limits login attempts without throttling public reads", async () => {
  for (let i = 0; i < 9; i++)
    expect(
      (
        await app.inject({
          url: "/api/auth/login",
          method: "POST",
          payload: { password: "incorrect" },
        })
      ).statusCode,
    ).toBe(401);
  expect(
    (
      await app.inject({
        url: "/api/auth/login",
        method: "POST",
        payload: { password: "incorrect" },
      })
    ).statusCode,
  ).toBe(429);
  expect((await app.inject("/api/rooms")).statusCode).toBe(200);
});

it("rejects duplicate normalized Russian names on create and edit", async () => {
  const form = new FormData();
  form.set("name", "Иван");
  expect((await upload("POST", "/api/players", form)).statusCode).toBe(201);
  form.set("name", "иван");
  expect((await upload("POST", "/api/players", form)).statusCode).toBe(409);
  form.set("name", "Олег");
  const other = (await upload("POST", "/api/players", form)).json();
  expect(other.code).toMatch(/^[a-f0-9]{6}$/);
  form.set("name", "ИВАН");
  expect((await upload("PATCH", `/api/players/${other.code}`, form)).statusCode).toBe(409);
});

it("imports mixed legacy and hex codes, photos, placeholders and escaped names", async () => {
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } })
    .png()
    .toBuffer();
  const file = join(dir, "players.json");
  await writeFile(
    file,
    JSON.stringify([
      {
        code: "Abram",
        name: "A &amp; B",
        image: `data:image/png;base64,${bytes.toString("base64")}`,
      },
      { code: "a1b2c3", name: "Иван", image: "/Herald.jpg" },
    ]),
  );
  execFileSync(process.execPath, ["--import", "tsx", "apps/server/scripts/import-mongo.ts", file], {
    env: { ...process.env, DATA_DIR: dir },
  });
  const seats = emptyRoom();
  seats[0].playerCode = "Abram";
  seats[1].playerCode = "a1b2c3";
  const state = (
    await app.inject({
      method: "PUT",
      url: "/api/rooms/1",
      headers: { cookie },
      payload: { baseVersion: 0, seats },
    })
  ).json();
  expect(state.seats[0].player).toMatchObject({ code: "Abram", name: "A & B" });
  expect(await sharp(join(dir, state.seats[0].player.imageUrl)).metadata()).toMatchObject({
    format: "webp",
  });
  expect(state.seats[1].player).toEqual({ code: "a1b2c3", name: "Иван", imageUrl: null });
  const form = new FormData();
  form.set("name", "иван");
  expect((await upload("POST", "/api/players", form)).statusCode).toBe(409);
  expect(
    (await app.inject({ method: "DELETE", url: "/api/players/Abram", headers: { cookie } }))
      .statusCode,
  ).toBe(204);
});

it("checks origin on login, authenticated mutations and socket handshakes", async () => {
  const forwarded = { "x-forwarded-proto": "https", "x-forwarded-host": "public.example" };
  async function login(origin: string, headers: Record<string, string> = {}) {
    return (
      await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { host: "internal:8080", origin, ...headers },
        payload: { password: "test-operator" },
      })
    ).statusCode;
  }
  expect(await login("http://internal:8080")).toBe(200);
  expect(await login("http://localhost:8080", { host: "localhost:8080" })).toBe(200);
  expect(await login("https://public.example", forwarded)).toBe(403);
  expect(
    (
      await app.inject({
        method: "DELETE",
        url: "/api/players/Abram",
        headers: { cookie, origin: "http://foreign.example" },
      })
    ).statusCode,
  ).toBe(403);
  await app.close();
  vi.stubEnv("TRUST_PROXY", "true");
  vi.stubEnv("ALLOWED_ORIGINS", "https://one.example, https://two.example");
  app = await createApp(dir, false);
  expect(await login("https://public.example", forwarded)).toBe(200);
  expect(await login("https://two.example")).toBe(200);
  expect(await login("https://foreign.example")).toBe(403);
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  for (const origin of [url, "https://one.example", "https://foreign.example"]) {
    const socket = io(url, {
      autoConnect: false,
      forceNew: true,
      transports: ["websocket"],
      reconnection: false,
      extraHeaders: { origin },
    });
    sockets.push(socket);
    const result = new Promise<boolean>((r) =>
      socket.once("connect", () => r(true)).once("connect_error", () => r(false)),
    );
    socket.connect();
    expect(await result).toBe(origin !== "https://foreign.example");
  }
});

it("validates signed session ids, expiry and production cookie flags", async () => {
  await app.close();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SESSION_SECRET", "test-signing-key");
  app = await createApp(dir, false);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { password: "test-operator" },
  });
  expect(login.cookies[0]).toMatchObject({ secure: true, httpOnly: true, sameSite: "Lax" });
  cookie = `muf_session=${login.cookies[0].value}`;
  const me = async (cookie: string) =>
    (await app.inject({ url: "/api/auth/me", headers: { cookie } })).json().admin;
  expect(await me(cookie)).toBe(true);
  expect(await me(`${cookie}x`)).toBe(false);
  const db = new Database(join(dir, "muf.db"));
  try {
    db.prepare("UPDATE sessions SET expires_at=?").run(Date.now() - 1);
  } finally {
    db.close();
  }
  expect(await me(cookie)).toBe(false);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/rooms/1/reset",
        headers: { cookie },
        payload: { baseVersion: 0 },
      })
    ).statusCode,
  ).toBe(401);
});

it("keeps a cookie-bearing overlay subscribed through logout and re-login", async () => {
  const socket = await connect(await app.listen({ host: "127.0.0.1", port: 0 }), true);
  await watchRoom(socket, 1);
  const write = { roomId: 1, baseVersion: 0, seats: emptyRoom() };
  for (const headers of [{ cookie }, { cookie }, {}])
    expect(
      (await app.inject({ method: "POST", url: "/api/auth/logout", headers })).statusCode,
    ).toBe(204);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: { origin: "https://foreign.example" },
      })
    ).statusCode,
  ).toBe(403);
  expect(await socket.timeout(1000).emitWithAck(events.update, write)).toMatchObject({ ok: false });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { password: "test-operator" },
  });
  const next = new Promise<Snapshot>((resolve) => socket.once(events.state, resolve));
  const res = await app.inject({
    method: "PUT",
    url: "/api/rooms/1",
    headers: { cookie: `muf_session=${login.cookies[0].value}` },
    payload: write,
  });
  expect(res.statusCode).toBe(200);
  expect(await next).toMatchObject({ version: 1 });
});
it.each(["true", "1", "127.0.0.1/32,::1"])(
  "limits forwarded clients independently with TRUST_PROXY=%s",
  async (setting) => {
    await app.close();
    vi.stubEnv("TRUST_PROXY", setting);
    app = await createApp(dir, false);
    const attempt = (ip: string) =>
      app.inject({
        remoteAddress: "127.0.0.1",
        method: "POST",
        url: "/api/auth/login",
        headers: { "x-forwarded-for": ip },
        payload: { password: "wrong" },
      });
    for (let i = 0; i < 10; i++) expect((await attempt("192.0.2.1")).statusCode).toBe(401);
    expect((await attempt("192.0.2.1")).statusCode).toBe(429);
    expect((await attempt("192.0.2.2")).statusCode).toBe(401);
  },
);
it.each([2, 3])(
  "migrates case-distinct legacy photos from v%i before deleting either alias",
  async (version) => {
    await app.close();
    const db = new Database(join(dir, "muf.db"));
    if (version === 2) db.exec("DROP TABLE sessions");
    db.pragma(`user_version=${version}`);
    const insert = db.prepare("INSERT INTO players(code,name,name_key,image) VALUES(?,?,?,?)");
    const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } })
      .webp()
      .toBuffer();
    for (const [i, code] of ["Abram", "abram"].entries()) {
      const filename = `${code}-0123456789abcdef.webp`;
      await writeFile(join(dir, "media", filename), bytes);
      insert.run(code, `Player ${i}`, `player ${i}`, filename);
    }
    insert.run("Missing", "Missing", "missing", "missing.webp");
    db.close();
    app = await createApp(dir, false);
    const players = (await app.inject("/api/players")).json();
    const first = players.find((p: { code: string }) => p.code === "Abram");
    const second = players.find((p: { code: string }) => p.code === "abram");
    expect(first.imageUrl).toMatch(/^\/media\/p1-[a-f0-9]{16}\.webp$/);
    expect(second.imageUrl).toMatch(/^\/media\/p2-[a-f0-9]{16}\.webp$/);
    await expect(access(join(dir, "media", "Abram-0123456789abcdef.webp"))).rejects.toThrow();
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { password: "test-operator" },
    });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/players/Abram",
          headers: { cookie: `muf_session=${login.cookies[0].value}` },
        })
      ).statusCode,
    ).toBe(204);
    expect((await app.inject(second.imageUrl)).rawPayload).toEqual(bytes);
  },
);

it("serves the SPA while rejecting reserved routes and traversal outside media", async () => {
  const { build } = await import("vite");
  const web = join(dir, "dist");
  await build({ root: "apps/web", logLevel: "silent", build: { outDir: web } });
  await app.close();
  app = await createApp(dir, false, web);
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  expect((await fetch(`${url}/room/1`)).headers.get("content-type")).toContain("text/html");
  for (const path of ["/api/x", "/media/x", "/socket.io/x"]) {
    const res = await fetch(url + path);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  }
  const res = await app.inject("/media/..%2fmuf.db");
  expect([400, 403, 404]).toContain(res.statusCode);
});

it("migrates legacy names in id order while preserving occupied suffixes", async () => {
  await app.close();
  const db = new Database(join(dir, "muf.db"));
  try {
    db.exec(`DROP INDEX players_name_key;
      ALTER TABLE players DROP COLUMN name_key;
      DROP TABLE sessions;
      PRAGMA user_version=1;`);
    const insert = db.prepare("INSERT INTO players(code,name) VALUES(?,?)");
    for (const [i, name] of ["Иван", "иван", "иван (2)", "Ｉvan", "Ivan"].entries())
      insert.run(String(i), name);
  } finally {
    db.close();
  }
  app = await createApp(dir, false);
  expect((await app.inject("/api/players")).json()).toEqual(
    expect.arrayContaining(
      ["Иван", "иван (3)", "иван (2)", "Ｉvan", "Ivan (2)"].map((name, i) => ({
        code: String(i),
        name,
        imageUrl: null,
      })),
    ),
  );
});

it("accepts only one of two competing publishers based on the same version", async () => {
  const socket = await connect(await app.listen({ host: "127.0.0.1", port: 0 }), true);
  const first = emptyRoom(),
    second = emptyRoom();
  first[0].revealed = true;
  second[1].dead = true;
  const [http, ack] = await Promise.all([
    app.inject({
      method: "PUT",
      url: "/api/rooms/1",
      headers: { cookie },
      payload: { seats: first, baseVersion: 0 },
    }),
    socket
      .timeout(1000)
      .emitWithAck(events.update, { roomId: 1, seats: second, baseVersion: 0 }) as Promise<Ack>,
  ]);
  const current = (await app.inject("/api/rooms/1")).json();
  expect(current.version).toBe(1);
  expect(current.seats).toEqual(
    (ack.ok ? second : first).map((seat) => ({ ...seat, player: null })),
  );
  const conflict = { error: { code: "CONFLICT" }, state: current };
  if (ack.ok) {
    expect(http.statusCode).toBe(409);
    expect(http.json()).toMatchObject(conflict);
  } else {
    expect(http.statusCode).toBe(200);
    expect(ack).toMatchObject(conflict);
  }
});
