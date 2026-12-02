import { code as playerCode, playerName } from "@muf/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { convert, imageTypes, removeImage, storeImage } from "./media.js";
import { nameKey, Problem, type Store } from "./store.js";

async function fields(req: FastifyRequest) {
  const invalid = () => new Problem(400, "INVALID_FORM", "Некорректные поля формы");
  if (!req.isMultipart()) throw invalid();
  let name: string | undefined,
    image: Buffer | undefined,
    remove = false;
  const seen = new Set<string>();
  for await (const part of req.parts()) {
    if (seen.has(part.fieldname)) throw invalid();
    seen.add(part.fieldname);
    if (part.type === "file") {
      if (part.fieldname !== "image" || !imageTypes.includes(part.mimetype)) throw invalid();
      image = await convert(await part.toBuffer());
    } else if (part.fieldname === "name" && !part.valueTruncated)
      name = playerName.parse(part.value);
    else if (part.fieldname === "removeImage" && part.value === "true") remove = true;
    else throw invalid();
  }
  if (remove && image) throw invalid();
  return { name, image, remove };
}
export function playerRoutes(app: FastifyInstance, store: Store, changed: (ids: number[]) => void) {
  app.get("/api/players", () => store.players());
  function cleanup(image: string | null) {
    try {
      removeImage(store.media, image);
    } catch (err) {
      app.log.warn({ err, image }, "Could not remove player image");
    }
  }
  async function write(req: FastifyRequest, existing?: string) {
    const form = await fields(req);
    const old = existing ? store.player(existing) : null;
    const code = old?.code ?? store.newCode(),
      name = playerName.parse(form.name ?? old?.name);
    let image = old?.image ?? null;
    let ids: number[];
    try {
      ids = store.db.transaction(() => {
        const id =
          old?.id ??
          store.db
            .prepare("INSERT INTO players(code,name,name_key) VALUES(?,?,?)")
            .run(code, name, nameKey(name)).lastInsertRowid;
        if (form.image) image = storeImage(store.media, id, form.image);
        if (form.remove) image = null;
        store.db
          .prepare(
            "UPDATE players SET name=?,name_key=?,image=?,updated_at=CURRENT_TIMESTAMP WHERE code=?",
          )
          .run(name, nameKey(name), image, code);
        return store.refresh(code, false);
      })();
    } catch (error) {
      if (image !== old?.image) cleanup(image);
      throw error;
    }
    changed(ids);
    if (old && old.image !== image) cleanup(old.image);
    return { name, code, imageUrl: image ? `/media/${image}` : null };
  }
  app.post("/api/players", async (req, reply) => reply.code(201).send(await write(req)));
  app.patch<{ Params: { code: string } }>("/api/players/:code", (req) =>
    write(req, playerCode.parse(req.params.code)),
  );
  app.delete<{ Params: { code: string } }>("/api/players/:code", (req, reply) => {
    const old = store.player(playerCode.parse(req.params.code));
    const ids = store.db.transaction(() => {
      store.db.prepare("DELETE FROM players WHERE code=?").run(old.code);
      return store.refresh(old.code, true);
    })();
    changed(ids);
    cleanup(old.image);
    return reply.code(204).send();
  });
}
