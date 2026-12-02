import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { code, playerName, ROOM_COUNT } from "@muf/shared";
import { decode } from "he";
import { z } from "zod";
import { convert, removeImage, storeImage } from "../src/media.js";
import { nameKey, Store } from "../src/store.js";

const path = process.argv[2];
if (!path) throw Error("Usage: npm run import:mongo -- export.json");
const rows = z
  .array(z.object({ code, name: z.string(), image: z.string().nullable().optional() }))
  .parse(JSON.parse(await readFile(path, "utf8")));
const store = new Store(
  resolve(process.env.DATA_DIR || "./data"),
  z.coerce
    .number()
    .int()
    .positive()
    .parse(process.env.ROOM_COUNT ?? ROOM_COUNT),
);
try {
  for (const row of rows) {
    const name = playerName.parse(decode(row.name));
    const match = row.image?.match(/^data:image\/(?:png|jpeg|webp);base64,([a-z\d+/=\s]+)$/i);
    if (row.image && row.image !== "/Herald.jpg" && !match) throw Error("Unsupported image");
    const bytes = match ? await convert(Buffer.from(match[1], "base64")) : null;
    const existing = store.db.prepare("SELECT name FROM players WHERE code=?").get(row.code) as
      | { name: string }
      | undefined;
    if (existing?.name === name) continue;
    let image: string | null = null;
    try {
      store.db.transaction(() => {
        const inserted = store.db
          .prepare("INSERT INTO players(code,name,name_key) VALUES(?,?,?)")
          .run(row.code, name, nameKey(name));
        if (bytes) {
          image = storeImage(store.media, inserted.lastInsertRowid, bytes);
          store.db.prepare("UPDATE players SET image=? WHERE code=?").run(image, row.code);
        }
      })();
    } catch (error) {
      removeImage(store.media, image);
      throw error;
    }
  }
  console.info("Import complete.");
} finally {
  store.db.close();
}
