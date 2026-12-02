import { events, type Player, player, type Snapshot, snapshot } from "@muf/shared";
import { useEffect, useState } from "react";
import { io } from "socket.io-client";
export class RoomConflict extends Error {
  constructor(
    readonly state: Snapshot,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`/api${url}`, options);
  if (!res.ok) {
    if (res.status === 401 && url !== "/auth/login" && location.pathname !== "/login") {
      location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
    }
    const data = await res.json();
    if (res.status === 409 && data.error?.code === "CONFLICT")
      throw new RoomConflict(snapshot.parse(data.state), data.error.message);
    throw Error(data.error?.message ?? "Ошибка запроса");
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}
export const message = (e: unknown) => (e instanceof Error ? e.message : "Ошибка запроса");
function subscription() {
  const socket = io();
  socket.on("disconnect", (reason) => {
    if (reason === "io server disconnect") socket.connect();
  });
  return socket;
}
export const offlineText = "Нет соединения с сервером — переподключаемся…";
export function usePlayers() {
  const [players, set] = useState<Player[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true,
      version = 0;
    const load = async () => {
      const n = ++version;
      try {
        const list = player.array().parse(await api("/players"));
        if (active && n === version) {
          set(list);
          setLoading(false);
          setError("");
        }
      } catch (e) {
        if (active && n === version) setError(message(e));
      }
    };
    const socket = subscription();
    socket.on("connect", load).on(events.players, load);
    void load();
    return () => {
      active = false;
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, []);
  return { players, error, loading };
}
export function useRoom(id: number) {
  const [room, set] = useState<Snapshot | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const socket = subscription();
    let active = true;
    let retry: ReturnType<typeof setTimeout>;
    const watch = () => {
      clearTimeout(retry);
      if (!socket.connected) return;
      socket
        .timeout(5000)
        .emit(events.watch, { roomId: id }, (err: Error | null, ack?: { ok: boolean }) => {
          if (active && socket.connected && (err || !ack?.ok)) {
            setOffline(true);
            retry = setTimeout(watch, 2000);
          }
        });
    };
    socket
      .on("connect", watch)
      .on("disconnect", () => setOffline(true))
      .on("connect_error", () => setOffline(true))
      .on(events.state, (data: unknown) => {
        const result = snapshot.safeParse(data);
        if (result.success && result.data.roomId === id) {
          setOffline(false);
          set((prev) =>
            !prev || prev.roomId !== id || prev.version <= result.data.version ? result.data : prev,
          );
        }
      });
    return () => {
      active = false;
      clearTimeout(retry);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [id]);
  return { room: room?.roomId === id ? room : null, offline };
}
