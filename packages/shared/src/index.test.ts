import { expect, it } from "vitest";
import { emptyRoom, roomState } from "./index.js";

it("accepts ten empty seats", () => expect(roomState.safeParse(emptyRoom()).success).toBe(true));
it.each([9, 11])("rejects %i seats", (n) =>
  expect(roomState.safeParse(Array(n).fill(emptyRoom()[0])).success).toBe(false),
);
it("rejects an unknown role", () =>
  expect(roomState.safeParse(emptyRoom().map((s) => ({ ...s, role: "other" }))).success).toBe(
    false,
  ));
it("rejects duplicate players", () =>
  expect(
    roomState.safeParse(emptyRoom().map((s) => ({ ...s, playerCode: "002abc" }))).success,
  ).toBe(false));
