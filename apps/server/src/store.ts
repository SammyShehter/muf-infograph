import { randomBytes } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  emptyRoom,
  emptySeat,
  type Player,
  type RoomState,
  roomState,
  type Snapshot,
} from "@muf/shared";
import Database from "better-sqlite3";
export function imageName(id: number | bigint) {
  return `p${id}-${randomBytes(8).toString("hex")}.webp`;
}
export class Problem extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export class Conflict extends Problem {
  constructor(readonly state: Snapshot) {
    super(409, "CONFLICT", "Стол изменён в другой вкладке — загружена актуальная версия");
  }
}
export const nameKey = (name: string) => name.normalize("NFKC").toLowerCase();
type Row = { id: number; state: string; version: number; updated_at: string };
type MediaMigration = { dir: string; copied: string[]; obsolete: Set<string>; version: number };
function migratePhotos(db: Database.Database, media: MediaMigration) {
  const photos = db.prepare("SELECT id,image FROM players WHERE image IS NOT NULL").all() as {
    id: number;
    image: string;
  }[];
  const update = db.prepare("UPDATE players SET image=? WHERE id=?");
  for (const { id, image } of photos) {
    const old = join(media.dir, image);
    if (!existsSync(old)) continue;
    const name = imageName(id),
      dest = join(media.dir, name);
    copyFileSync(old, dest, constants.COPYFILE_EXCL);
    media.copied.push(dest);
    update.run(name, id);
    media.obsolete.add(old);
  }
}
const migrations = [
  (db: Database.Database) =>
    db.exec(
      `
CREATE TABLE players(id INTEGER PRIMARY KEY,code TEXT UNIQUE NOT NULL,name TEXT NOT NULL UNIQUE COLLATE NOCASE,image TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE rooms(id INTEGER PRIMARY KEY,state TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
`,
    ),
  (db: Database.Database) => {
    db.exec("ALTER TABLE players ADD COLUMN name_key TEXT NOT NULL DEFAULT ''");
    const rows = db.prepare("SELECT id,name FROM players ORDER BY id").all() as {
      id: number;
      name: string;
    }[];
    const reserved = new Set(rows.map((row) => nameKey(row.name)));
    const used = new Set<string>();
    const update = db.prepare("UPDATE players SET name=?, name_key=? WHERE id=?");
    for (const row of rows) {
      let name = row.name;
      if (used.has(nameKey(name))) {
        let n = 2;
        do {
          const suffix = ` (${n++})`;
          name = row.name.slice(0, 30 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
        } while (reserved.has(nameKey(name)) || used.has(nameKey(name)));
      }
      used.add(nameKey(name));
      update.run(name, nameKey(name), row.id);
    }
    db.exec("CREATE UNIQUE INDEX players_name_key ON players(name_key)");
  },
  (db: Database.Database, media: MediaMigration) => {
    db.exec(`CREATE TABLE sessions(id TEXT PRIMARY KEY NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
 CREATE INDEX sessions_expiry ON sessions(expires_at)`);
    migratePhotos(db, media);
  },
  // Circle 2 databases already at v3 have sessions but still use legacy photo names.
  (db: Database.Database, media: MediaMigration) => {
    if (media.version === 3) migratePhotos(db, media);
  },
];
export class Store {
  db: Database.Database;
  media: string;
  constructor(
    dir: string,
    readonly count: number,
  ) {
    this.media = join(dir, "media");
    mkdirSync(this.media, { recursive: true });
    this.db = new Database(join(dir, "muf.db"));
    this.db.pragma("journal_mode = WAL");
    const copied: string[] = [],
      obsolete = new Set<string>();

    try {
      this.db
        .transaction(() => {
          const version = Number(this.db.pragma("user_version", { simple: true }));
          if (version > migrations.length) throw new Error("Unsupported database version");
          const media = { dir: this.media, copied, obsolete, version };
          for (let i = version; i < migrations.length; i++) {
            migrations[i](this.db, media);
            this.db.pragma(`user_version = ${i + 1}`);
          }
          const insert = this.db.prepare("INSERT OR IGNORE INTO rooms(id,state) VALUES(?,?)");
          for (let i = 1; i <= count; i++) insert.run(i, JSON.stringify(emptyRoom()));
        })
        .immediate();
    } catch (err) {
      for (const path of copied) rmSync(path, { force: true });
      this.db.close();
      throw err;
    }
    for (const path of obsolete) rmSync(path, { force: true });
  }
  players(): Player[] {
    return this.db
      .prepare(
        "SELECT code,name,'/media/' || image AS imageUrl FROM players ORDER BY name COLLATE NOCASE",
      )
      .all() as Player[];
  }
  player(code: string) {
    const p = this.db.prepare("SELECT id,code,name,image FROM players WHERE code=?").get(code) as
      | { id: number; code: string; name: string; image: string | null }
      | undefined;
    if (!p) throw new Problem(404, "NOT_FOUND", "Игрок не найден");
    return p;
  }
  newCode() {
    let code: string;
    do {
      code = randomBytes(3).toString("hex");
    } while (this.db.prepare("SELECT 1 FROM players WHERE code=?").get(code));
    return code;
  }
  rows() {
    return this.db.prepare("SELECT * FROM rooms ORDER BY id").all() as Row[];
  }
  seats(row: Row) {
    return roomState.parse(JSON.parse(row.state));
  }
  resolve(id: number): Snapshot {
    const row = this.db.prepare("SELECT * FROM rooms WHERE id=?").get(id) as Row;
    const players = new Map(this.players().map((p) => [p.code, p]));
    return {
      roomId: id,
      version: row.version,
      seats: this.seats(row).map((s) => ({
        ...s,
        player: players.get(s.playerCode ?? "") ?? null,
      })),
    };
  }
  save(id: number, input: RoomState, baseVersion: number) {
    const seats = roomState.parse(input);
    this.db.transaction(() => {
      const updated = this.db
        .prepare(
          "UPDATE rooms SET state=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND version=?",
        )
        .run(JSON.stringify(seats), id, baseVersion);
      if (!updated.changes) throw new Conflict(this.resolve(id));
      const codes = new Set(this.players().map((p) => p.code));
      if (seats.some((s) => s.playerCode && !codes.has(s.playerCode)))
        throw new Problem(400, "UNKNOWN_PLAYER", "Игрок не найден");
    })();
  }
  refresh(code: string, deleted: boolean) {
    const affected: number[] = [];
    for (const row of this.rows()) {
      const seats = this.seats(row);
      if (seats.some((s) => s.playerCode === code)) {
        this.save(
          row.id,
          seats.map((s) => (deleted && s.playerCode === code ? emptySeat() : s)),
          row.version,
        );
        affected.push(row.id);
      }
    }
    return affected;
  }
}
