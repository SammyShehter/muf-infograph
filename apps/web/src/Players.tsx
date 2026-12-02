import type { Player } from "@muf/shared";
import { useEffect, useRef, useState } from "react";
import Cropper, { type Area } from "react-easy-crop";
import { api, message, usePlayers } from "./api";

import { Confirm, Dialog, Loading } from "./Controls";

async function cropPhoto(url: string, area: Area) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 600;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Не удалось обработать фото");
  ctx.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, 600, 600);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("Не удалось обработать фото"))),
      "image/webp",
      0.9,
    ),
  );
}
function Editor({ player, close }: { player: Player | null; close: () => void }) {
  const [name, setName] = useState(player?.name ?? ""),
    [url, setUrl] = useState(""),
    [remove, setRemove] = useState(false);
  const [crop, setCrop] = useState({ x: 0, y: 0 }),
    [zoom, setZoom] = useState(1),
    [area, setArea] = useState<Area | null>(null);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const blocked = busy || !!photoError || Boolean(url && !area);
  const title = player ? "Редактирование игрока" : "Новый игрок";
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  return (
    <Dialog title={title} close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (blocked) return;
          setBusy(true);
          setError("");
          try {
            const data = new FormData();
            data.set("name", name);
            if (url && area) data.set("image", await cropPhoto(url, area), "photo.webp");
            else if (remove) data.set("removeImage", "true");
            await api(`/players${player ? `/${player.code}` : ""}`, {
              method: player ? "PATCH" : "POST",
              body: data,
            });
            close();
          } catch (e) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Имя
          <input required maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Фото
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setPhotoError("");
              setUrl("");
              setArea(null);
              setError("");
              if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
                setPhotoError("Выберите фото JPEG, PNG или WebP");
                return;
              }
              if (file.size > 8 * 1024 * 1024) {
                setPhotoError("Фото превышает 8 МБ");
                return;
              }
              setZoom(1);
              setCrop({ x: 0, y: 0 });
              setUrl(URL.createObjectURL(file));
              setRemove(false);
            }}
          />
        </label>
        {(url || photoError) && (
          <button
            type="button"
            onClick={() => {
              if (input.current) input.current.value = "";
              setUrl("");
              setPhotoError("");
              setArea(null);
            }}
          >
            Убрать выбранное фото
          </button>
        )}
        {photoError && <p role="alert">{photoError}</p>}
        {url && (
          <>
            <div className="crop">
              <Cropper
                image={url}
                crop={crop}
                zoom={zoom}
                aspect={1}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={(_, pixels) => setArea(pixels)}
                mediaProps={{ onError: () => setPhotoError("Не удалось прочитать фото") }}
              />
            </div>
            <label>
              Масштаб
              <input
                type="range"
                min="1"
                max="3"
                step="0.05"
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
              />
            </label>
          </>
        )}
        {player?.imageUrl && !url && (
          <label>
            <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} />{" "}
            Удалить фото
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="submit" className="primary" disabled={blocked}>
            Сохранить
          </button>
          <button type="button" onClick={close}>
            Отмена
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function Players() {
  const { players, error, loading } = usePlayers(),
    [filter, setFilter] = useState(""),
    [editing, setEditing] = useState<Player | null | undefined>(),
    [deleting, setDeleting] = useState<Player | null>(null),
    [failure, setFailure] = useState("");
  const visible = players.filter((p) =>
    p.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <h1>Игроки</h1>
      <div className="toolbar">
        <input
          type="search"
          aria-label="Поиск игроков"
          placeholder="Поиск по имени"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="primary" type="button" onClick={() => setEditing(null)}>
          Добавить игрока
        </button>
      </div>
      {editing !== undefined && <Editor player={editing} close={() => setEditing(undefined)} />}
      {deleting && (
        <Confirm
          title={`Удалить игрока «${deleting.name}»?`}
          action="Удалить"
          close={() => setDeleting(null)}
          confirm={async () => {
            setDeleting(null);
            setFailure("");
            try {
              await api(`/players/${deleting.code}`, { method: "DELETE" });
            } catch (e) {
              setFailure(message(e));
            }
          }}
        />
      )}
      {(failure || error) && <p role="alert">{failure || error}</p>}
      {loading && !error && <Loading />}
      {!loading && !visible.length && (
        <p className="panel empty">{filter ? "Игроки не найдены" : "Пока нет игроков"}</p>
      )}
      <div className="grid">
        {visible.map((p) => (
          <article className="panel player-tile" key={p.code}>
            <img
              className="avatar"
              width="72"
              height="72"
              src={p.imageUrl ?? "/Herald.jpg"}
              alt=""
            />
            <h2>{p.name}</h2>
            <div className="actions">
              {(["Изменить", "Удалить"] as const).map((action, i) => (
                <button
                  type="button"
                  key={action}
                  className="icon-btn"
                  title={action}
                  aria-label={`${action} · ${p.name}`}
                  onClick={() => (i ? setDeleting(p) : setEditing(p))}
                >
                  {i ? "×" : "✎"}
                </button>
              ))}
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
