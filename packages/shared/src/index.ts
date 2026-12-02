import { z } from "zod";
export const ROOM_COUNT = 8;
export const SEATS = 10;
export const code = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
export const playerName = z.string().trim().min(1).max(30);
export const player = z.object({ code, name: playerName, imageUrl: z.string().nullable() });
export type Player = z.infer<typeof player>;
export const role = z.enum(["civilian", "mafia", "don", "sheriff"]);
export const seat = z.object({
  playerCode: code.nullable(),
  role,
  dead: z.boolean(),
  voted: z.boolean(),
  revealed: z.boolean(),
});
export type Seat = z.infer<typeof seat>;
export const roomState = z
  .array(seat)
  .length(SEATS)
  .refine((seats) => {
    const codes = seats.flatMap((s) => (s.playerCode ? [s.playerCode] : []));
    return new Set(codes).size === codes.length;
  }, "Игрок уже за столом");
export type RoomState = z.infer<typeof roomState>;
export const emptySeat = (): Seat => ({
  playerCode: null,
  role: "civilian",
  dead: false,
  voted: false,
  revealed: false,
});
export const emptyRoom = (): RoomState => Array.from({ length: SEATS }, emptySeat);
export const watch = z.object({ roomId: z.number().int().positive() });
export const base = z.object({ baseVersion: z.number().int().nonnegative() });
export const roomWrite = base.extend({ seats: roomState });
export const update = watch.extend(roomWrite.shape);
export const snapshot = watch.extend({
  version: z.number().int().nonnegative(),
  seats: z.array(seat.extend({ player: player.nullable() })).length(SEATS),
});
export type Snapshot = z.infer<typeof snapshot>;
export type ResolvedSeat = Snapshot["seats"][number];
export type RoomInfo = { id: number; updatedAt: string; seatsFilled: number };
export const events = {
  watch: "room:watch",
  update: "room:update",
  state: "room:state",
  players: "players:changed",
} as const;
export type Ack =
  | { ok: true }
  | { ok: false; error: string }
  | { ok: false; error: { code: "CONFLICT" }; state: Snapshot };
