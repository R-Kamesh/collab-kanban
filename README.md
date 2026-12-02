# Collab Kanban

[![CI](https://github.com/R-Kamesh/collab-kanban/actions/workflows/ci.yml/badge.svg)](https://github.com/R-Kamesh/collab-kanban/actions/workflows/ci.yml) [![Live demo](https://img.shields.io/badge/live-collab--kanban--web.onrender.com-5b5bd6)](https://collab-kanban-web.onrender.com)

A real-time collaborative workspace and Kanban issue tracker, in the style of Linear and Trello. Several people can work on the same board at once: card moves, edits, comments and who's online sync instantly over WebSockets. Board reads are served from a Redis cache, and edits use optimistic concurrency, so a stale write gets a `409 Conflict` instead of silently overwriting someone else's change.

| Layer | Stack |
| --- | --- |
| Frontend | React 18 (Vite), Tailwind CSS, Zustand, @dnd-kit, Axios, socket.io-client, Lucide |
| Backend | Node.js 24 LTS, Express, Mongoose (MongoDB 7), ioredis (Redis 7), Socket.io + `@socket.io/redis-adapter` |
| Security | JWT (15 min access token + 7 day rotating HttpOnly refresh cookie), bcryptjs, zod, helmet, cors, Redis-backed express-rate-limit |
| Infra | Docker Compose with healthchecks, nginx reverse proxy, seed script, latency and WebSocket benchmark |
| Docs | [Engineering guide](docs/ENGINEERING_GUIDE.md) (every design decision explained, with interview Q&A) · [Project report](PROJECT_REPORT.md) |
| Quality | 43 API/socket integration tests (node:test + supertest, real MongoDB + Redis), Vitest store tests, Playwright two-browser end-to-end tests, GitHub Actions CI |

---

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        UI["React SPA<br/>Zustand stores<br/>@dnd-kit board"]
    end

    subgraph frontend["frontend container (nginx :80 → host :3000)"]
        NGINX["nginx<br/>static SPA + reverse proxy"]
    end

    subgraph backend["backend container (:5000)"]
        API["Express REST API<br/>auth · RBAC · zod · rate limit"]
        WS["Socket.io server<br/>JWT handshake · rooms"]
    end

    subgraph data["data services"]
        MONGO[("MongoDB 7<br/>users · workspaces · boards<br/>tasks · activity logs")]
        REDIS[("Redis 7<br/>board:{id} cache · presence sets<br/>refresh tokens · rate limits<br/>Socket.io pub/sub")]
    end

    UI -- "HTTPS /api/*" --> NGINX
    UI <-- "WebSocket /socket.io" --> NGINX
    NGINX -- "proxy_pass backend:5000" --> API
    NGINX <-- "upgrade" --> WS
    API -- "Mongoose" --> MONGO
    API -- "cache-aside GET / MULTI invalidate" --> REDIS
    WS -- "presence SADD/SREM (Lua)" --> REDIS
    WS <-- "redis-adapter pub/sub" --> REDIS
    API -. "emit task:moved / task:updated" .-> WS
```

### Request flow for `GET /api/boards/:boardId`

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Express
    participant R as Redis
    participant M as MongoDB
    C->>A: GET /api/boards/:id (Bearer JWT)
    A->>A: authenticate → validate → RBAC (membership cached in Redis)
    alt ?nocache=true
        A->>M: Board + members + tasks (index boardId,status,order)
        A-->>C: 200 · X-Cache: MISS · X-Response-Time-Ms
    else cache enabled
        A->>R: MGET board:{id}, boardgen:{id}
        alt payload present
            A-->>C: 200 · X-Cache: HIT · X-Response-Time-Ms
        else miss
            A->>M: build payload
            A->>R: SET board:{id} EX 300 (only if generation unchanged)
            A-->>C: 200 · X-Cache: MISS · X-Response-Time-Ms
        end
    end
```

---

## Quick start (Docker)

You need Docker with Compose v2.

```bash
# 1. Configure environment
cp .env.example .env
# Replace both JWT secrets with real random values (each must be 32+ characters, and they must differ):
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

# 2. Build and start everything (mongo, redis, backend, frontend) and wait until all are healthy
docker compose up -d --build --wait

# 3. Load demo data
docker compose exec backend node scripts/seed.js

# 4. Open the app
#    http://localhost:3000
```

Every demo account uses the password **`Password123`**:

| Email | Role in "Acme Product Team" |
| --- | --- |
| `alice@demo.test` | ADMIN (owner) |
| `bob@demo.test` | MEMBER |
| `carol@demo.test` | MEMBER |
| `dave@demo.test` | not a member (use him to try the invite flow) |

To see real-time sync, open two browser profiles (or a normal and a private window), sign in as Alice and as Bob, and open the same board. Drag cards around, edit a task in both windows, and watch the presence avatars.

Useful commands:

```bash
docker compose ps                         # health status of every service
docker compose logs -f backend            # API + socket logs
curl -s localhost:5000/api/health         # {"status":"ok","mongo":true,"redis":true,...}
docker compose down                       # stop (data volumes are kept)
docker compose down -v                    # stop and wipe MongoDB/Redis data
```

---

## Running the benchmark

```bash
docker compose exec backend node scripts/benchmark.js
# keep the generated workspace/board afterwards:
docker compose exec backend node scripts/benchmark.js --keep
```

What it does:

1. **Seeds** one workspace, one board, **500 tasks** spread across `BACKLOG`, `IN_PROGRESS`, `IN_REVIEW` and `DONE` (with labels, assignees and comments), plus 1 admin and 100 member accounts.
2. **HTTP latency:** sends **200 requests** per scenario to `GET /api/boards/:boardId?nocache=true` (MongoDB) and to the cached `GET /api/boards/:boardId` (Redis). Each runs both one at a time and with 10 requests in parallel. It prints average, p50, p95 and p99 latency, requests per second, the server-side `X-Response-Time-Ms`, the `X-Cache` hit counts, and the percentage speedup.
3. **WebSocket fan-out:** opens **100 concurrent `socket.io-client` connections**, each signed in with a valid JWT, all joined to the same `board:{boardId}` room. It then emits **500 `task:move` events** and prints:
   - the delivery success rate: messages received ÷ (accepted moves × 99 peers)
   - average, p95 and p99 broadcast latency (time from send to receipt by the other clients)
   - ack round-trip time and throughput

It finishes with a **resume-ready summary** and the full results as JSON. Numbers depend on your hardware. Run it a couple of times; the first run includes JIT and connection-pool warm-up.

Settings can be tuned in `.env` (they're passed through to the container by docker-compose):

| Variable | Default | Meaning |
| --- | --- | --- |
| `BENCHMARK_REQUESTS` | 200 | HTTP requests per scenario |
| `BENCHMARK_CONCURRENCY` | 10 | Requests in flight at once for the concurrent scenarios |
| `BENCHMARK_SOCKET_CLIENTS` | 100 | Concurrent socket.io clients |
| `BENCHMARK_MOVE_EVENTS` | 500 | `task:move` events emitted |

`BENCHMARK_TASKS`, `BENCHMARK_WARMUP`, `BENCHMARK_MOVE_CONCURRENCY` and `BENCHMARK_DELIVERY_TIMEOUT_MS` are also read by the script. Set them with `docker compose exec -e NAME=value backend node scripts/benchmark.js`.

### Measured results

Three consecutive runs on a laptop (16 GB RAM, MongoDB 8.0 and Redis 7.0 running locally under WSL2, server and 100 socket clients on the same machine):

| Metric | MongoDB (`?nocache=true`) | Redis cache |
| --- | --- | --- |
| Board load, 500 tasks, average | 13.9–15.4 ms | 3.6–4.3 ms (**3.5–3.9× faster**) |
| Board load, p95 | 17.6–20.1 ms | 7.5–8.4 ms |
| Throughput, 10 concurrent clients | 95–106 req/s | 584–667 req/s |

| WebSocket fan-out (100 clients, 500 moves) | Result |
| --- | --- |
| Messages delivered | 49,500 / 49,500 (**100%**) |
| Average end-to-end propagation | 59–74 ms (p95 74–97 ms) |

---

## Testing

Every suite runs against **real** MongoDB and Redis, not mocks, and runs in CI on every push ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

| Suite | Command | What it covers |
| --- | --- | --- |
| Backend integration (43 tests) | `cd backend && npm test` | Auth (rotation, two-tab grace window, stolen-token replay revoking every session, CORS), RBAC (404 vs 403, owner and last-admin guards, instant role changes despite the cache), tasks (per-board numbering under concurrency, 409 conflicts, exactly-one-winner races, single-card moves, column rebalancing), cache (HIT/MISS, `?nocache`, invalidation on every write, the generation check that blocks stale refills), sockets (auth, presence with multiple tabs, ghost users from a crashed server, broadcasts that skip the sender, socket moves, flood throttling, kicks on removal, board deletion) |
| Frontend unit (7 tests) | `cd frontend && npm test` | The board store: optimistic moves, rapid repeated moves (no false conflict), conflict handling, rollback, version ordering of live events, live highlights |
| End-to-end (8 tests) | `cd frontend && npm run test:e2e` | Two real Chromium browsers signed in as different users: registration and session restore, presence, a drag-and-drop move appearing live for the teammate, live task creation, live comments, and a simultaneous edit caught as a conflict |

The backend tests use the database `collab_kanban_test` and Redis logical DB 15, and wipe both at the start. The end-to-end tests start the backend and Vite automatically if they aren't already running, and re-seed the demo data first.

---

## Design preview (no backend needed)

To look at the full UI without Docker, MongoDB or Redis:

```bash
cd frontend
npm install
npm run dev
# open http://localhost:5173/dev/mock.html
```

`dev/mock.html` runs the real app against an in-memory mock API and a fake socket. Simulated teammates move cards, comment, and join or leave the board every few seconds, so you can see the live highlights and presence. Useful query parameters:
- `?path=/boards/b-roadmap` opens a board directly
- `?view=login` shows the sign-in page
- `?theme=dark` or `?theme=light` forces a theme

None of this is included in the production build.

UI highlights:
- light and dark themes
- a ⌘K / Ctrl+K command palette
- `C` to create a task and `/` to filter
- a slide-over task panel with a properties rail
- cards that pulse and show who just moved or edited them
- the Redis/Mongo cache telemetry pill on the board header

## Local development (without building the frontend image)

```bash
docker compose up -d mongo redis backend --wait   # API on :5000
cd frontend
npm install
npm run dev                                       # http://localhost:5173
```

The Vite dev server proxies `/api` and `/socket.io` to `localhost:5000`, so the browser sees a single origin, just like it does behind nginx.

To run the backend on the host instead:

```bash
cd backend
npm install
# MONGO_URI=mongodb://localhost:27017/collab_kanban REDIS_URL=redis://localhost:6379 plus the JWT_* secrets in backend/.env
npm run dev
```

---

## Deploy to Render (free tier)

The repo includes a [`render.yaml`](render.yaml) Blueprint. It creates three Render services, and the database lives on MongoDB Atlas:

| Service | What it is |
| --- | --- |
| `collab-kanban-web` | nginx serving the React app, and forwarding `/api` and `/socket.io` to the API |
| `collab-kanban-api` | Express + Socket.io (Docker) |
| `collab-kanban-redis` | Render Key Value (Redis-compatible), private to your account |
| MongoDB | MongoDB Atlas free M0 cluster (created by you, outside Render) |

The browser only ever talks to the web service, so the refresh cookie and WebSockets work the same way they do locally.

### 1. Push the code to GitHub
Create an **empty** repository on github.com (no README or .gitignore), then run:
```bash
git init
git add .
git commit -m "Collab Kanban"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```
`.env`, `node_modules` and `dist` are already in `.gitignore`, so your secrets aren't uploaded.

### 2. Create the MongoDB Atlas database
1. On cloud.mongodb.com, create a **free M0** cluster. Keep the database and Render in nearby regions. `render.yaml` uses `singapore`, which suits an Atlas cluster in `ap-south-1` (Mumbai) or `ap-southeast-1`. If your cluster is elsewhere, change `region:` in `render.yaml` to match.
2. **Database Access** → add a database user with a password. Avoid `@ : / ?` in the password, or URL-encode them.
3. **Network Access** → add `0.0.0.0/0`. Render's free services don't have fixed IP addresses.
4. **Connect → Drivers** → copy the connection string and add the database name before the `?`:
   `mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/collab_kanban?retryWrites=true&w=majority`

### 3. Create the Blueprint on Render
1. On dashboard.render.com, choose **New → Blueprint**, connect your GitHub account, and select the repository.
2. Render reads `render.yaml` and asks for these values:

   | Variable | Value |
   | --- | --- |
   | `MONGO_URI` (api) | the Atlas string from step 2 |
   | `CLIENT_ORIGIN` (api) | `https://collab-kanban-web.onrender.com` |
   | `BACKEND_UPSTREAM` (web) | `https://collab-kanban-api.onrender.com` |

   If Render adds a suffix to a name because it's taken (for example `collab-kanban-api-x1y2`), use the actual URLs shown on each service's page. Update the two values under **Environment**, then choose **Manual Deploy → Deploy latest commit** on that service.
3. Choose **Apply**. The first build takes a few minutes. The JWT secrets are generated automatically.

### 4. Check it works
- `https://<web-url>/healthz` should return `ok`.
- `https://<web-url>/api/health` should show `"mongo":true,"redis":true`. **`clientIp` must be your own public IP** (compare with a "what is my IP" site). If it shows a private or proxy address, rate limiting would treat every user as the same person: change `TRUST_PROXY` on the API (try `2`, `3` or `4`), redeploy, and check again.
- Open `https://<web-url>`, register an account, and create a board.

### 5. Optional: load the demo data
Render's free plan has no shell, and its Key Value store is private, so seed MongoDB directly from your computer:
```powershell
cd backend
$env:MONGO_URI = "mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/collab_kanban?retryWrites=true&w=majority"
node scripts/seed.js --skip-redis
Remove-Item Env:MONGO_URI
```
Then sign in at your web URL as `alice@demo.test` / `Password123`. The demo accounts are public, so delete or change them if you share the link widely.

### Free-tier behaviour
- Free web services **sleep after about 15 minutes without traffic**. The first visit afterwards takes 30–60 seconds while both services wake up, and open WebSocket connections drop and reconnect.
- Free Key Value has **no persistence**. After a restart, users simply sign in again, and the cache refills itself.
- Run the benchmark against your **local Docker** setup. Free instances (512 MB, shared CPU) aren't representative, and the benchmark needs shell access.
- To stay always-on, switch both web services to a paid instance type, or run `docker-compose.yml` on a small VPS.

---

## Engineering notes

### Authentication and token rotation
- **Access tokens** (15 min, HS256, with issuer and audience checks) are kept **only in memory** on the client.
- **Refresh tokens** (7 days) are sent as an `HttpOnly; SameSite=Strict; Path=/api/auth` cookie. Each token has a unique ID that's stored in Redis (`refresh:{jti}`), so **every refresh token works once**: a Lua script atomically marks it rotated and a new pair is issued.
- **Reuse detection:** presenting an old, already-used refresh token revokes **every session** for that user.
- **Multi-tab grace window:** if two tabs refresh at the same moment, the loser gets a retryable `409 REFRESH_IN_PROGRESS` instead of being logged out.
- **Axios interceptor:** concurrent 401s (`TOKEN_EXPIRED`) share **one** refresh request, and the original request is retried **once**.
- **Proactive renewal:** the client renews the access token a minute before it expires and extends the live socket in place (`auth:refresh`), so the WebSocket is never dropped at the 15-minute mark.
- **Sockets:** the socket.io handshake is authenticated with the same JWT. The server disconnects a socket when its token expires (`auth:expired`); the client refreshes and reconnects, or extends the session in place with `auth:refresh`.

### Workspace RBAC
`authorize(resource, role)` works out which workspace governs a request from a workspace, board or task ID, then checks the member's role. Roles are cached in Redis for 60 s and cleared on every membership change.

| Action | MEMBER | ADMIN |
| --- | :---: | :---: |
| View boards and tasks, create, edit, drag-and-drop move, comment | ✅ | ✅ |
| Invite members, change roles, remove members | | ✅ |
| Create or delete boards, delete tasks | | ✅ |

Non-members get `404` so they can't tell a workspace exists; members without the required role get `403`. The owner can't be demoted or removed, and the last admin can't be removed: an atomic conditional update enforces this.

### Redis cache-aside
- `GET /api/boards/:boardId` is cached under `board:{boardId}` for 300 s, stored as a pre-serialised JSON string. A HIT is written straight to the response without re-encoding.
- Every board response carries `X-Cache: HIT|MISS` and `X-Response-Time-Ms`. Add `?nocache=true` to bypass Redis completely.
- **Atomic invalidation:** any task create, update, move, delete or comment runs `MULTI INCR boardgen:{id}; UNLINK board:{id}; EXEC`.
- **No stale refills:** a cache miss only writes back if `boardgen` still equals the value it read before querying MongoDB (Lua compare-and-set). A slow read that overlaps a write can therefore never cache stale data.

### Real-time sync and optimistic concurrency
- `@socket.io/redis-adapter` sends broadcasts through Redis pub/sub, so any number of backend copies can serve the same room.
- **Presence (crash-safe):** each open tab holds a *lease* in a Redis sorted set, `presence:lease:{boardId}`: the member is `userId|socketId` and the score is the lease's expiry time. Every server renews its own sockets' leases on a heartbeat (every 15 s, leases last 45 s). If a server crashes without cleaning up, its leases simply expire, and the next heartbeat on a surviving server prunes them and broadcasts the corrected list. A user counts as present while any of their tabs holds a live lease, so closing one of two tabs doesn't make them disappear.
- **Version checks:** every task has an integer `version`. Updates and moves run `findOneAndUpdate({ _id, version: clientVersion }, { ..., $inc: { version: 1 } })`. If the version doesn't match, the server returns **HTTP 409 `VERSION_CONFLICT`** together with the current task. The UI offers "overwrite with mine" or "discard mine".
- **Broadcasts:** successful writes emit `task:moved`, `task:updated`, `task:created`, `task:deleted` or `task:commented` to room `board:{boardId}`. The client that made the change sends an `X-Socket-Id` header so it doesn't receive its own broadcast back.
- **Rapid repeated moves:** the client sends moves for one card one at a time. Drops made while a request is in flight collapse into one follow-up that carries the version the server just returned, so fast dragging never produces a false `409`.
- **Ordering:** cards use spaced numeric positions, so moving a card updates **only that card**. A column is re-spaced automatically if floating-point precision runs out.

### MongoDB indexes
- `Task`: `{ boardId: 1, status: 1, order: 1 }` serves board rendering and column ordering. `{ boardId: 1, number: 1 }` (unique) backs Linear-style IDs like `PR-42`. `{ assigneeId: 1, status: 1 }` covers per-assignee queries.
- `Board`: `{ workspaceId: 1 }`
- `Workspace`: `{ 'members.user': 1 }`
- `ActivityLog`: `{ boardId: 1, createdAt: -1 }`, plus a 90-day TTL index for automatic retention.

---

## API reference

All endpoints are under `/api`. Errors always have the shape `{ "error": { "code", "message", "details?" } }`.

| Method | Path | Role | Notes |
| --- | --- | --- | --- |
| GET | `/health` | public | MongoDB and Redis status (not rate limited) |
| POST | `/auth/register` | public | `{ name, email, password }` → `{ user, accessToken }` and sets the refresh cookie. Also creates a personal workspace |
| POST | `/auth/login` | public | `{ email, password }` |
| POST | `/auth/refresh` | cookie | Rotates the refresh token, returns a new access token |
| POST | `/auth/logout` | cookie | Revokes the current refresh token |
| POST | `/auth/logout-all` | auth | Revokes every session |
| GET | `/auth/me` | auth | Current user |
| GET | `/workspaces` | auth | Workspaces you belong to, with your role and counts |
| POST | `/workspaces` | auth | Create (the creator becomes ADMIN) |
| GET | `/workspaces/:id` | MEMBER | Members and boards |
| PATCH / DELETE | `/workspaces/:id` | ADMIN / owner | Rename, or delete everything |
| GET / POST | `/workspaces/:id/boards` | MEMBER / ADMIN | List or create boards |
| POST | `/workspaces/:id/members` | ADMIN | Invite a registered user: `{ email, role }` |
| PATCH | `/workspaces/:id/members/:userId` | ADMIN | `{ role }` |
| DELETE | `/workspaces/:id/members/:userId` | ADMIN, or yourself | Remove a member, or leave |
| GET | `/boards/:id[?nocache=true]` | MEMBER | Cached board payload, with `X-Cache` and `X-Response-Time-Ms` headers |
| PATCH / DELETE | `/boards/:id` | ADMIN | Update or delete a board |
| GET | `/boards/:id/activity?limit=50` | MEMBER | Activity log |
| POST | `/tasks` | MEMBER | `{ boardId, title, status?, priority?, assigneeId?, labels?, dueDate?, description? }` |
| GET | `/tasks/:id` | MEMBER | Full task with comments |
| PATCH | `/tasks/:id` | MEMBER | `{ version, ...fields }`; `409` on a stale version |
| PATCH | `/tasks/:id/move` | MEMBER | `{ status, prevTaskId, nextTaskId, version }`; `409` on a stale version |
| DELETE | `/tasks/:id` | ADMIN | |
| POST | `/tasks/:id/comments` | MEMBER | `{ body }` |

### Socket.io events

| Direction | Event | Payload |
| --- | --- | --- |
| client → server | `board:join` / `board:leave` | `{ boardId }`, acknowledged with `{ ok, users }` |
| client → server | `task:move` | `{ taskId, status, prevTaskId, nextTaskId, version, clientTs?, moveId? }`, acknowledged with `{ ok, task }` |
| client → server | `auth:refresh` | `{ token }` |
| server → client | `presence:update` | `{ boardId, users }` |
| server → client | `task:created` / `task:updated` / `task:moved` / `task:deleted` / `task:commented` | `{ boardId, task \| taskId, actor, meta, emittedAt }` |
| server → client | `board:updated` / `board:deleted` / `board:access-revoked` | board events |
| server → client | `workspace:*`, `board:created`, `board:removed` | dashboard updates (sent to the `user:{id}` room) |
| server → client | `auth:expired` | the client refreshes its token and reconnects |

---

## Project layout

```
.
├── docker-compose.yml        mongo, redis, backend, frontend (all with healthchecks)
├── render.yaml               Render Blueprint (API, web, Key Value)
├── .env.example
├── backend/
│   ├── server.js             Express + Socket.io bootstrap, graceful shutdown
│   ├── scripts/              seed.js, benchmark.js
│   ├── test/                 integration tests (auth, rbac, tasks, cache, realtime)
│   └── src/
│       ├── config/           db.js (Mongoose), redis.js (ioredis clients, keys, cache helpers)
│       ├── models/           User, Workspace, Board, Task, ActivityLog
│       ├── middleware/       auth, rbac, validate (zod), rateLimiter (Redis store), errorHandler
│       ├── controllers/      auth, workspace, board, task
│       ├── routes/           auth, workspace, board, task
│       └── sockets/          socketHandler.js (rooms, presence, task:move)
└── frontend/
    ├── Dockerfile, nginx.conf.template (backend address set via env)
    ├── e2e/                  Playwright tests: two real browsers on one board
    └── src/
        ├── api/              axiosClient.js (refresh interceptor), socket.js
        ├── store/            useAuthStore.js, useWorkspaceStore.js, useBoardStore.js (+ .test.js)
        ├── components/       Navbar, KanbanBoard, TaskColumn, TaskCard, TaskModal, ActiveUsersBadge
        ├── pages/            Login, Register, Dashboard, BoardView
        └── lib/ui.js         status, priority and formatting helpers
```

## Troubleshooting

- **`JWT_ACCESS_SECRET must be set in .env`** when running compose: copy `.env.example` to `.env` and fill in both secrets.
- **Backend stays unhealthy:** run `docker compose logs backend`. Secrets shorter than 32 characters, or two identical secrets, stop the server at startup.
- **Signed out after a reload over plain HTTP on a custom domain:** keep `COOKIE_SECURE=false` locally. Over HTTPS, set `COOKIE_SECURE=true`.
- **`429 RATE_LIMITED`:** raise `RATE_LIMIT_MAX` or `AUTH_RATE_LIMIT_MAX` in `.env`. The benchmark clears its own loopback counters between phases.
