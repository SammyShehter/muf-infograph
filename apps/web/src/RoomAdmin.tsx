import {
  emptyRoom,
  type Player,
  type RoomState,
  role,
  roomState,
  type Seat,
  type Snapshot,
} from "@muf/shared";
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { api, message, offlineText, RoomConflict, usePlayers, useRoom } from "./api";
import { Confirm, Loading } from "./Controls";
import { changeSeat, deal, draftReducer, scheduleLive } from "./state";

const labels = { civilian: "Мирный", mafia: "Мафия", don: "Дон", sheriff: "Шериф" };
function PlayerSelect({
  players,
  current,
  taken,
  onSelect,
  index,
}: {
  players: Player[];
  current: string | null;
  taken: Set<string | null>;
  onSelect: (code: string | null) => void;
  index: number;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState("");
  const selected = players.find((p) => p.code === current),
    trigger = useRef<HTMLButtonElement>(null),
    search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) search.current?.focus();
  }, [open]);
  const visible = players.filter((p) =>
    p.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const choose = (code: string | null) => {
    onSelect(code);
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <fieldset
      aria-label="Выбор игрока"
      className="picker"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="picker-trigger"
        aria-expanded={open}
        aria-label={`Игрок, место ${index + 1}: ${selected?.name ?? "Пустое место"}`}
        onClick={() => {
          setQuery("");
          setOpen(!open);
        }}
      >
        {selected && (
          <img className="mini-avatar" src={selected.imageUrl ?? "/Herald.jpg"} alt="" />
        )}
        <span>{selected?.name ?? "Пустое место"}</span>
        <span aria-hidden="true">⌄</span>
      </button>
      {open && (
        <div className="picker-menu">
          <input
            ref={search}
            type="search"
            aria-label="Поиск игрока"
            placeholder="Поиск по имени"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="options">
            <button type="button" onClick={() => choose(null)}>
              Пустое место
            </button>
            {visible.map((p) => (
              <button
                type="button"
                key={p.code}
                disabled={p.code !== current && taken.has(p.code)}
                onClick={() => choose(p.code)}
              >
                <img className="mini-avatar" src={p.imageUrl ?? "/Herald.jpg"} alt="" />
                {p.name}
              </button>
            ))}
            {!visible.length && <p className="muted">Игроки не найдены</p>}
          </div>
        </div>
      )}
    </fieldset>
  );
}
export function RoomAdmin({ id }: { id: number }) {
  const { room, offline } = useRoom(id),
    { players, error: playersError } = usePlayers();
  const [draft, dispatch] = useReducer(draftReducer, null),
    [live, setLive] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [clipboard, setClipboard] = useState(""),
    [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"deal" | "clear" | null>(null);
  const inFlight = useRef<{ draft: NonNullable<typeof draft>; result: Promise<Snapshot> } | null>(
    null,
  );
  const pending = useRef(draft);
  useLayoutEffect(() => {
    pending.current = live ? draft : null;
  }, [live, draft]);
  const publish = useCallback(
    (value: NonNullable<typeof draft>) =>
      api<Snapshot>(`/rooms/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      }),
    [id],
  );
  useLayoutEffect(
    () => () => {
      const value = pending.current,
        previous = inFlight.current;
      if (!value || previous?.draft === value) return;
      // If an older edit is being saved, use its acknowledged version for the final edit.
      const final = previous
        ? previous.result.then((state) => publish({ ...value, baseVersion: state.version }))
        : publish(value);
      void final.catch(() => {});
    },
    [publish],
  );
  const [saved, setSaved] = useState<typeof room>(null);
  const latest = saved && (!room || saved.version > room.version) ? saved : room;
  const seats = draft?.seats ?? latest?.seats;
  const send = useCallback(async () => {
    if (!draft || inFlight.current) return;
    setBusy(true);
    setError("");
    const request = publish(draft);
    inFlight.current = { draft, result: request };
    try {
      const result = await request;
      if (pending.current === draft) pending.current = null;
      else if (pending.current)
        pending.current = { ...pending.current, baseVersion: result.version };
      setSaved(result);
      dispatch({ type: "published", draft, version: result.version });
    } catch (e) {
      if (e instanceof RoomConflict) {
        pending.current = null;
        setSaved(e.state);
        dispatch({ type: "conflict" });
        setNotice(e.message);
      } else setError(message(e));
    } finally {
      inFlight.current = null;
      setBusy(false);
    }
  }, [draft, publish]);
  useEffect(
    () => scheduleLive(live && !!draft && !busy && !error, send),
    [live, draft, busy, error, send],
  );
  function stage(next: RoomState) {
    setError("");
    if (!latest) return;
    setNotice("");
    dispatch({ type: "edit", seats: roomState.parse(next), baseVersion: latest.version });
  }
  const path = `/room/${id}`;
  const taken = new Set(seats?.map((s) => s.playerCode));
  const status = offline
    ? "Нет соединения"
    : busy
      ? "Отправка…"
      : draft
        ? "Есть несохранённые изменения"
        : latest
          ? "Сохранено"
          : "Загрузка…";
  return (
    <>
      <h1>Стол №{id}</h1>
      {offline && <p role="status">{offlineText}</p>}
      {(error || playersError) && <p role="alert">{error || playersError}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="control-layout">
        <section className="seat-list" aria-label="Места стола">
          {!seats && <Loading />}
          {seats?.map((seat, i) => {
            const patch = (v: Partial<Seat>) => stage(changeSeat(seats, i, v));
            return (
              <fieldset className={`panel seat-row ${seat.dead ? "eliminated" : ""}`} key={i}>
                <legend className="sr">Место {i + 1}</legend>
                <div className="seat-head">
                  <span className="seat-number">{String(i + 1).padStart(2, "0")}</span>
                  <PlayerSelect
                    index={i}
                    current={seat.playerCode}
                    players={players}
                    taken={taken}
                    onSelect={(playerCode) => patch({ playerCode })}
                  />
                </div>
                <div className="seat-controls">
                  <fieldset className="segments" aria-label="Роль">
                    {role.options.map((r) => (
                      <button
                        type="button"
                        key={r}
                        className={r}
                        aria-pressed={seat.role === r}
                        onClick={() => patch({ role: r })}
                      >
                        {labels[r]}
                      </button>
                    ))}
                  </fieldset>
                  <div className="chips">
                    {(["dead", "voted", "revealed"] as const).map((key, j) => (
                      <button
                        type="button"
                        key={key}
                        aria-pressed={seat[key]}
                        onClick={() => patch({ [key]: !seat[key] })}
                      >
                        {["Убит", "Заголосован", "Карта открыта"][j]}
                      </button>
                    ))}
                  </div>
                </div>
              </fieldset>
            );
          })}
        </section>
        <aside className="panel desk">
          <h2>Предпросмотр эфира</h2>
          <div className="preview">
            <iframe title="Эфир стола" src={path} />
          </div>
          <label htmlFor="obs-url">Ссылка для OBS</label>
          <div className="obs">
            <input
              id="obs-url"
              readOnly
              value={location.origin + path}
              onFocus={(e) => e.target.select()}
            />
            <button
              type="button"
              aria-label="Скопировать ссылку для OBS"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(location.origin + path);
                  setClipboard("Ссылка скопирована");
                } catch {
                  setClipboard("Не удалось скопировать ссылку");
                }
              }}
            >
              Копировать
            </button>
          </div>
          {clipboard && <small role="status">{clipboard}</small>}
          <div className="live-line">
            <label className="switch">
              <input
                type="checkbox"
                role="switch"
                aria-checked={live}
                checked={live}
                onChange={(e) => setLive(e.target.checked)}
              />
              Прямой эфир
            </label>
            <span
              className="pill"
              data-ready={!offline && !busy && !draft && !!latest}
              role="status"
            >
              {status}
            </span>
          </div>
          {(!live || error) && (
            <button className="primary" type="button" disabled={!draft || busy} onClick={send}>
              Подтвердить
            </button>
          )}
          <div className="actions desk-actions">
            <button type="button" disabled={!seats} onClick={() => setConfirm("deal")}>
              Раздача
            </button>
            <button type="button" disabled={!seats} onClick={() => setConfirm("clear")}>
              Очистить стол
            </button>
          </div>
        </aside>
      </div>
      {confirm && seats && (
        <Confirm
          title={
            confirm === "deal"
              ? "Начать новую раздачу с теми же игроками?"
              : "Очистить все места стола?"
          }
          action={confirm === "deal" ? "Раздача" : "Очистить стол"}
          close={() => setConfirm(null)}
          confirm={() => {
            stage(confirm === "deal" ? deal(seats) : emptyRoom());
            setConfirm(null);
          }}
        />
      )}
    </>
  );
}
