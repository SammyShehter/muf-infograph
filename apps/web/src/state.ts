import { emptySeat, type RoomState, type Seat } from "@muf/shared";
export function deal(seats: RoomState) {
  return seats.map((s) => ({ ...emptySeat(), playerCode: s.playerCode }));
}
export function changeSeat(seats: RoomState, index: number, patch: Partial<Seat>) {
  return seats.map((seat, i) => (i === index ? { ...seat, ...patch } : seat));
}
export function scheduleLive(live: boolean, send: () => void) {
  if (!live) return;
  const timer = setTimeout(send, 150);
  return () => clearTimeout(timer);
}

type Draft = { seats: RoomState; baseVersion: number };
type DraftAction =
  | { type: "edit"; seats: RoomState; baseVersion: number }
  | { type: "published"; draft: Draft; version: number }
  | { type: "conflict" };
export function draftReducer(current: Draft | null, action: DraftAction): Draft | null {
  switch (action.type) {
    case "edit":
      return { seats: action.seats, baseVersion: current?.baseVersion ?? action.baseVersion };
    case "published":
      return !current || current === action.draft
        ? null
        : { ...current, baseVersion: action.version };
    case "conflict":
      return null;
  }
}
