import type { RoomInfo } from "@muf/shared";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  Navigate,
  NavLink,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { api, message, offlineText } from "./api";
import { Loading } from "./Controls";
import { Overlay } from "./overlay/Overlay";
import { Players } from "./Players";
import { RoomAdmin } from "./RoomAdmin";
import "./style.scss";

function useSession() {
  const [admin, set] = useState<boolean | null>(null),
    [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout>;
    const load = () =>
      api<{ admin: boolean }>("/auth/me")
        .then((s) => {
          if (active) {
            fail("");
            set(s.admin);
          }
        })
        .catch((e) => {
          if (active) {
            fail(message(e));
            retry = setTimeout(load, 2000);
          }
        });
    void load();
    return () => {
      clearTimeout(retry);
      active = false;
    };
  }, []);
  return { admin, error };
}
function Protected() {
  const { admin, error } = useOutletContext<ReturnType<typeof useSession>>();
  const location = useLocation();
  if (error)
    return (
      <p role="alert">{location.pathname.startsWith("/admin/rooms/") ? offlineText : error}</p>
    );
  if (admin === null) return <Loading />;
  if (!admin)
    return (
      <Navigate
        replace
        to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`}
      />
    );
  return <Outlet />;
}
function Login() {
  const [password, set] = useState(""),
    [error, fail] = useState(""),
    nav = useNavigate(),
    [params] = useSearchParams();
  return (
    <form
      className="panel login"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api("/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password }),
          });
          const next = params.get("next");
          nav(next && /^\/admin(?:\/|$|\?)/.test(next) ? next : "/admin", { replace: true });
        } catch (e) {
          fail(message(e));
        }
      }}
    >
      <h1>Вход оператора</h1>
      <label>
        Пароль
        <input
          required
          autoComplete="current-password"
          type="password"
          value={password}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <button className="primary" type="submit">
        Войти
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
function useTables() {
  const [rooms, set] = useState<RoomInfo[] | null>(null),
    [error, fail] = useState("");
  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await api<RoomInfo[]>("/rooms");
        if (active) {
          set(data);
          fail("");
        }
      } catch (e) {
        if (active) {
          fail(message(e));
          timer = setTimeout(load, 2000);
        }
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return { rooms, error };
}
function Tables() {
  const { rooms, error } = useTables();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  function relative(time: string) {
    const minutes = Math.max(
      0,
      Math.floor((now - Date.parse(`${time.replace(" ", "T")}Z`)) / 60000),
    );
    if (!minutes) return "только что";
    const fmt = new Intl.RelativeTimeFormat("ru");
    if (minutes < 60) return fmt.format(-minutes, "minute");
    if (minutes < 1440) return fmt.format(-Math.floor(minutes / 60), "hour");
    return fmt.format(-Math.floor(minutes / 1440), "day");
  }
  return (
    <>
      <h1>Турнирные столы</h1>
      {error && <p role="alert">{error}</p>}
      {!rooms && <Loading />}
      {rooms?.length === 0 && <p>Столов пока нет</p>}
      <div className="grid">
        {rooms?.map((r) => (
          <article className="panel table-card" key={r.id}>
            <h2>Стол №{r.id}</h2>
            <div className="occupancy">
              <div className="dots" aria-hidden="true">
                {Array.from({ length: 10 }, (_, i) => (
                  <i key={i} className={i < r.seatsFilled ? "filled" : ""} />
                ))}
              </div>
              <span>{r.seatsFilled} / 10 мест</span>
            </div>
            <p className="muted">Обновлено {relative(r.updatedAt)}</p>
            <div className="actions">
              <Link className="btn primary" to={`/admin/rooms/${r.id}`}>
                Управление
              </Link>
              <Link className="btn" to={`/room/${r.id}`}>
                Эфир OBS
              </Link>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
function RoomRoute({ admin = false }: { admin?: boolean }) {
  const { id } = useParams(),
    { rooms, error } = useTables();
  if (!id || !/^\d+$/.test(id) || String(Number(id)) !== id) return <Missing />;
  if (!rooms) return admin ? error ? <p role="status">{offlineText}</p> : <Loading /> : null;
  if (!rooms.some((r) => r.id === Number(id))) return <Missing />;
  return admin ? <RoomAdmin key={id} id={Number(id)} /> : <Overlay key={id} id={Number(id)} />;
}
function Missing() {
  return (
    <section className="panel missing">
      <h1>404 · Страница не найдена</h1>
      <Link to="/">К списку столов</Link>
    </section>
  );
}
function Shell() {
  return <ShellContent key={useLocation().pathname.split("/")[1]} />;
}
function ShellContent() {
  const nav = useNavigate(),
    session = useSession();
  const [failure, setFailure] = useState("");
  return (
    <div className="shell">
      <header>
        <div className="bar">
          <Link className="brand" to="/">
            Мафия · Эфир
          </Link>
          <nav aria-label="Навигация">
            <NavLink end to="/">
              Столы
            </NavLink>
            <NavLink end to="/admin">
              Игроки
            </NavLink>
          </nav>
          {session.admin && (
            <button
              className="logout"
              type="button"
              onClick={async () => {
                try {
                  await api("/auth/logout", { method: "POST" });
                  setFailure("");
                  nav("/login", { replace: true });
                } catch (e) {
                  setFailure(message(e));
                }
              }}
            >
              Выйти
            </button>
          )}
        </div>
      </header>
      <main className="content">
        {failure && <p role="alert">{failure}</p>}
        <Outlet context={session} />
      </main>
    </div>
  );
}
function LegacyRoom() {
  const { id } = useParams();
  return <Navigate replace to={`/admin/rooms/${id}`} />;
}
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <BrowserRouter>
      <Routes>
        <Route path="/room/admin/:id" element={<LegacyRoom />} />
        <Route path="/room/:id" element={<RoomRoute />} />
        <Route element={<Shell />}>
          <Route index element={<Tables />} />
          <Route path="login" element={<Login />} />
          <Route element={<Protected />}>
            <Route path="admin" element={<Players />} />
            <Route path="admin/rooms/:id" element={<RoomRoute admin />} />
          </Route>
          <Route path="*" element={<Missing />} />
        </Route>
      </Routes>
    </BrowserRouter>,
  );
