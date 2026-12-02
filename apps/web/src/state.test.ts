import { emptyRoom } from "@muf/shared";
import { expect, it, vi } from "vitest";
import { changeSeat, deal, draftReducer, scheduleLive } from "./state";

it("changes a seat immutably and preserves both statuses on reveal", () => {
  const seats = changeSeat(emptyRoom(), 0, {
    playerCode: "abcdef",
    role: "don",
    dead: true,
    voted: true,
  });
  const changed = changeSeat(seats, 0, { revealed: true });
  expect(seats[0].revealed).toBe(false);
  expect(changed[0]).toEqual({ ...seats[0], revealed: true });
  expect(deal(changed)).toEqual(changeSeat(emptyRoom(), 0, { playerCode: "abcdef" }));
  expect(emptyRoom().every((s) => s.playerCode === null)).toBe(true);
});
it("debounces live edits and cancels a pending send when staging", () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    scheduleLive(true, send)?.();
    scheduleLive(false, send);
    vi.advanceTimersByTime(200);
    expect(send).not.toHaveBeenCalled();
    scheduleLive(true, send);
    vi.advanceTimersByTime(149);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("preserves newer live edits when an earlier publish finishes", () => {
  const first = emptyRoom();
  const newer = changeSeat(first, 1, { dead: true });
  const original = { seats: first, baseVersion: 3 };
  const pending = draftReducer(original, { type: "edit", seats: newer, baseVersion: 5 });
  expect(pending?.baseVersion).toBe(3);
  expect(draftReducer(pending, { type: "published", draft: original, version: 4 })).toEqual({
    seats: newer,
    baseVersion: 4,
  });
  expect(draftReducer(original, { type: "published", draft: original, version: 4 })).toBeNull();
  expect(draftReducer(pending, { type: "conflict" })).toBeNull();
});
