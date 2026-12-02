# MUF Infograph

A Russian-language live broadcast overlay for Mafia tournaments. One operator controls ten seats at each table. OBS displays portraits, seat numbers, role cards and elimination markers in a transparent browser source.

## Features

- Open the table directory at `/`. Each table links to its public overlay and operator console.
- Manage searchable player profiles at `/admin`. Crop, rename, replace or remove photos.
- Select players and roles, mark deaths and votes, and flip cards independently. Live mode publishes edits after 150 ms. Switch it off to stage a change and press **Подтвердить**.
- **Раздача** resets statuses and roles with the same players. **Очистить стол** empties all ten seats. Both follow the selected publishing mode.
- Preview the broadcast and copy its OBS URL from the console.

## Architecture

```mermaid
flowchart LR
  Operator[React operator console] -->|Signed cookie + REST| Server[Fastify]
  Server -->|Room snapshots via Socket.IO| Operator
  Server -->|Room snapshots via Socket.IO| OBS[OBS browser source]
  Server --> DB[(SQLite in WAL mode)]
  Server -->|Sharp| Media[WebP files]
  OBS -->|Immutable media URLs| Server
```

Node 24 and npm workspaces host the strict TypeScript projects. `packages/shared` defines Zod schemas and socket contracts. `apps/server` owns authentication, SQLite, image conversion and broadcasts. `apps/web` uses Vite, React, React Router, Sass and react-easy-crop. Fastify serves the built frontend in production.

## Quick start

### Development

With Node 24, run the following from the repository root.

```sh
npm install
npm run dev
```

Open the Vite URL shown in the terminal (normally http://localhost:5173). Vite proxies API, media and socket requests to port 8080. The development password defaults to `admin`. Export environment variables in your shell to override development settings.

### Docker Compose

Copy `.env.example` to `.env`. Set a private operator password and a high-entropy session secret. Create `./data` and give the container's node user (UID 1000 on Linux) write access. Run `docker compose up --build` and open http://localhost:8080. For remote operation, terminate HTTPS at a reverse proxy with WebSocket support so browsers can send the secure session cookie.

For a direct production install, run `npm ci`, `npm run build` and `npm start` with the production environment exported. Check availability at `/api/health`.

| Variable        | Default                         | Purpose                                                                                                                                                                                        |
| --------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HOST_PORT       | 8080                            | Published Compose host port. Inside the container, Compose sets PORT=8080 and DATA_DIR=/app/data.                                                                                              |
| TRUST_PROXY     | false                           | Trusted proxy hop count, comma-separated IPs/CIDRs, or true behind a dedicated trusted proxy. The proxy must overwrite X-Forwarded-Proto and X-Forwarded-Host with the public scheme and host. |
| ALLOWED_ORIGINS | Empty                           | Additional exact browser origins allowed for REST mutations and socket handshakes, separated by commas. The request’s own origin is always allowed.                                            |
| PORT            | 8080                            | HTTP and Socket.IO listener                                                                                                                                                                    |
| DATA_DIR        | ./data                          | Database and media directory                                                                                                                                                                   |
| ADMIN_PASSWORD  | admin in development            | Operator password, required in production                                                                                                                                                      |
| SESSION_SECRET  | Random per development process  | Signs 30-day session cookies, required in production                                                                                                                                           |
| ROOM_COUNT      | 8                               | Number of active tables                                                                                                                                                                        |
| NODE_ENV        | Development behavior when unset | Set to production to require credentials and secure cookies                                                                                                                                    |

## OBS setup

1. Open a table's **Управление** link and sign in.
2. Set the seating and use **Скопировать ссылку для OBS**.
3. Add a Browser Source in OBS, paste the URL and set its viewport to the canvas size (for example 1920 × 1080).
4. Position it over the camera feed. The cards appear along the bottom. Use the operator preview to check edits.

## Import old players

Export the old collection with `mongoexport --db muf --collection players --jsonArray --out players.json`. Stop the application, back up the data directory, and run this command from the root with dependencies installed and the target DATA_DIR exported.

```sh
npm run import:mongo -- /path/to/players.json
```

The importer preserves codes, decodes HTML entities in names and converts embedded photos to WebP. Herald placeholders become empty photos. Each row commits independently. Rerunning skips existing matching code/name pairs. Conflicting names or codes stop the import.

## Verification

Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`. Vitest uses temporary databases and ephemeral sockets.

## Screenshots

Tournament screenshots will be added in `docs/`.
