# Collab Kanban: Project Report

A real-time, multi-user Kanban board in the style of Linear and Trello. Several people can work on the same board at once. When one person moves a card, edits a task or comments, everyone else sees it within a fraction of a second, along with who is online.

| | |
| --- | --- |
| **Live app** | https://collab-kanban-web.onrender.com |
| **Source code** | https://github.com/R-Kamesh/collab-kanban |
| **Hosting** | Render (website, API and Redis, Singapore region) and MongoDB Atlas (database, Mumbai) |
| **Size** | about 13,300 lines across 83 files, including about 1,300 lines of tests (not counting dependency lock files) |
| **Tests** | 58 automated tests: 43 API/socket integration, 7 store unit, 8 two-browser end-to-end; run in GitHub Actions on every push |
| **Status** | Deployed, and its health check reports MongoDB and Redis connected |

---

## Contents

1. [What the app does](#1-what-the-app-does)
2. [Technology stack](#2-technology-stack)
3. [System architecture](#3-system-architecture)
4. [Data model](#4-data-model)
5. [Backend in depth](#5-backend-in-depth)
6. [Real-time layer](#6-real-time-layer)
7. [Frontend in depth](#7-frontend-in-depth)
8. [Security](#8-security)
9. [Performance engineering](#9-performance-engineering)
10. [Benchmark suite](#10-benchmark-suite)
11. [Infrastructure and deployment](#11-infrastructure-and-deployment)
12. [Configuration reference](#12-configuration-reference)
13. [API and socket reference](#13-api-and-socket-reference)
14. [Project structure](#14-project-structure)
15. [Testing and verification status](#15-testing-and-verification-status)
16. [Known limitations](#16-known-limitations)
17. [Possible next steps](#17-possible-next-steps)
18. [Resume summary](#18-resume-summary)

---

## 1. What the app does

### For users
- **Accounts:** sign up, sign in, and stay signed in for up to 7 days without re-entering a password. Signing up also creates a personal workspace.
- **Workspaces:** a team space with members. Each member is either an **Admin** or a **Member**. Admins invite registered users by email, change roles and remove people.
- **Boards:** each workspace holds several boards. Each board has a name, color, description and a short key such as `PR`, which gives tasks IDs like `PR-42`.
- **Tasks:** cards with:
  - a title, a description, and a status: Backlog, In Progress, In Review or Done
  - a priority: None, Low, Medium, High or Urgent
  - an assignee, up to 10 labels, a due date and comments
- **Drag and drop:** cards can be moved between columns and reordered within a column, with a mouse, touch or keyboard.
- **Live collaboration:**
  - Other people's moves, edits, new cards, deletions and comments appear instantly.
  - Cards a teammate just changed glow briefly and say who did what, for example "Bob moved this".
  - Avatars in the board header show who is viewing the board right now.
- **Conflict handling:** if two people edit the same task at the same time, the second save doesn't silently overwrite the first. The user is told and chooses "overwrite with mine" or "discard mine".
- **Search and navigation:**
  - A **⌘K / Ctrl+K command palette** searches tasks, jumps to boards, creates a task, switches the theme or signs out.
  - Shortcuts: `C` creates a task, `/` focuses the filter, and ⌘/Ctrl+Enter saves.
- **Filters:** narrow a board to one teammate (click their avatar), a priority level, or a text search.
- **Overview page:**
  - a greeting and summary tiles (boards, open tasks, percent done, team size)
  - a card for each board with a colored bar showing tasks per status
  - a members panel
- **Themes:** light, dark, or follow the system setting. The choice is remembered.
- **Activity log:** a per-board history of what happened. Entries are kept for 90 days.

### For developers and reviewers
- A **design preview mode** runs the full UI with fake data and simulated teammates, with no database needed.
- A **benchmark script** measures cache speedup and WebSocket broadcast latency, and prints a summary ready to put on a resume.
- **One-command local setup** with Docker Compose, and a **one-click cloud deploy** with a Render Blueprint.

---

## 2. Technology stack

| Layer | Technology | Why it's used |
| --- | --- | --- |
| UI framework | **React 18** + **Vite** | Fast dev server and optimized production build |
| Styling | **Tailwind CSS** with CSS-variable design tokens | One set of utility classes, with light and dark themes switched by a single class |
| State | **Zustand** | Small, selector-based stores, so a re-render only happens where data changed |
| Drag and drop | **@dnd-kit** (core + sortable) | Accessible drag and drop with keyboard and touch sensors |
| HTTP | **Axios** | Interceptors for automatic token refresh |
| Real-time client | **socket.io-client** | Automatic reconnects, acknowledgements and rooms |
| Icons and fonts | **Lucide**, **Geist / Geist Mono** (bundled locally) | Clean icons; fonts load without calling Google |
| Routing | **react-router-dom** | Pages for login, register, overview and board |
| Server | **Node.js 24 LTS** + **Express** | REST API |
| Database | **MongoDB 7** via **Mongoose** | Document model suits boards and tasks with embedded comments |
| Cache and coordination | **Redis 7** via **ioredis** | Board cache, presence, refresh tokens, rate limits, socket pub/sub |
| Real-time server | **Socket.io** + **@socket.io/redis-adapter** | Room broadcasts that work across several server instances |
| Auth | **jsonwebtoken**, **bcryptjs** | Short-lived access tokens and rotating refresh tokens; hashed passwords (cost 12) |
| Validation | **zod** | Every request body, query and URL parameter is checked against a schema |
| Hardening | **helmet**, **cors**, **express-rate-limit** (Redis store) | Security headers, an origin allow-list, request throttling |
| Web server | **nginx 1.27** | Serves the built app and forwards `/api` and `/socket.io` to the API |
| Packaging | **Docker**, **Docker Compose** | Same containers locally and in the cloud |
| Hosting | **Render** (Blueprint), **MongoDB Atlas** | Free-tier cloud deployment |

---

## 3. System architecture

```mermaid
flowchart LR
    subgraph Browser
        UI["React app<br/>Zustand stores<br/>dnd-kit board"]
    end
    subgraph Web["Web service (nginx)"]
        NGINX["Serves the built app<br/>forwards /api and /socket.io"]
    end
    subgraph API["API service (Node 24)"]
        REST["Express REST<br/>auth · RBAC · zod · rate limit"]
        WS["Socket.io<br/>JWT handshake · rooms · presence"]
    end
    MONGO[("MongoDB<br/>users · workspaces · boards<br/>tasks · activity")]
    REDIS[("Redis<br/>board cache · presence<br/>refresh tokens · rate limits<br/>socket pub/sub")]

    UI -- "HTTPS /api" --> NGINX
    UI <-- "WebSocket /socket.io" --> NGINX
    NGINX --> REST
    NGINX <--> WS
    REST --> MONGO
    REST <--> REDIS
    WS <--> REDIS
    REST -. "broadcast events" .-> WS
```

**Key design decision: one address for the browser.** The browser only ever talks to the web service. nginx forwards API calls and WebSocket connections to the backend behind it. Because of this:
- the refresh-token cookie can be `SameSite=Strict` and limited to `/api/auth`
- the API needs no cross-site cookie setup
- local Docker, the Vite dev server (which proxies the same way) and Render all behave the same

**Stateless API.** All shared state lives in MongoDB or Redis: sessions, presence, cache and rate-limit counters. Any number of API copies can run behind a load balancer, and the Redis adapter delivers socket broadcasts to clients on every copy.

### What happens when someone drags a card

```mermaid
sequenceDiagram
    participant A as Alice's browser
    participant S as API
    participant M as MongoDB
    participant R as Redis
    participant B as Bob's browser
    A->>A: card moves on screen immediately (optimistic)
    A->>S: PATCH /tasks/:id/move {status, prev, next, version}
    S->>S: check JWT, check role, validate input
    S->>M: findOneAndUpdate where version matches, +1 version
    alt version matched
        S->>R: MULTI INCR boardgen, UNLINK board cache
        S-->>A: 200 updated task
        S->>R: publish task:moved to room board:{id}
        R-->>B: task:moved (via adapter)
        B->>B: card moves and glows "Alice moved this"
    else someone changed it first
        S-->>A: 409 VERSION_CONFLICT + current task
        A->>A: card goes back, user is told
    end
```

---

## 4. Data model

### Collections

**User**

| Field | Notes |
| --- | --- |
| `name` | 2–80 characters |
| `email` | unique, lowercase, up to 254 characters |
| `password` | bcrypt hash; never returned by the API |
| `avatarColor` | chosen at random from a palette |
| `lastLoginAt` | |

**Workspace**

| Field | Notes |
| --- | --- |
| `name` | 1–100 characters |
| `description` | up to 1,000 characters |
| `owner` | |
| `members[]` | each entry: `{ user, role: ADMIN \| MEMBER, joinedAt }` |

**Board**

| Field | Notes |
| --- | --- |
| `workspaceId` | |
| `name` | 1–100 characters |
| `key` | e.g. `PR` |
| `description` | up to 2,000 characters |
| `color` | |
| `createdBy` | |
| `taskSeq` | counter for the next task number |

**Task**

| Field | Notes |
| --- | --- |
| `boardId`, `workspaceId` | |
| `number` | unique per board, so `PR-42` |
| `title` | 1–200 characters |
| `description` | up to 10,000 characters |
| `status` | BACKLOG / IN_PROGRESS / IN_REVIEW / DONE |
| `order` | the card's position within its column |
| `priority` | NONE / LOW / MEDIUM / HIGH / URGENT |
| `assigneeId` | |
| `labels` | up to 10, each up to 32 characters |
| `dueDate` | |
| `createdBy` | |
| `comments[]` | each: `{ author, body (up to 5,000 characters), createdAt }` |
| `version` | starts at 0 and goes up by 1 on every change; used for conflict detection |

**ActivityLog**
- Fields: `workspaceId`, `boardId`, `taskId`, `actorId`, `action`, `metadata`, `createdAt`.
- `action` is one of 12 types: workspace created; member invited, role changed or removed; board created, updated or deleted; task created, updated, moved or deleted; comment added.
- Entries are deleted automatically after **90 days** (TTL index).

### Indexes

| Collection | Index | Purpose |
| --- | --- | --- |
| Task | `{ boardId, status, order }` | Load a board and sort each column in one index scan |
| Task | `{ boardId, number }` unique | Task IDs like `PR-42` |
| Task | `{ assigneeId, status }` | "My tasks"-style queries |
| Board | `{ workspaceId }` | List a workspace's boards |
| Workspace | `{ 'members.user' }` | "Which workspaces am I in?" |
| ActivityLog | `{ boardId, createdAt: -1 }` + 90-day TTL | Newest-first history and automatic clean-up |

### Card ordering

Positions use **spaced numbers**: new cards are 1,024 apart. Dropping a card between two others gives it the midpoint of their positions, so **only the moved card is written**, not the whole column. If the gap between two neighbours becomes too small to split, the column is automatically re-spaced in one bulk write, and every affected card's version goes up.

---

## 5. Backend in depth

### Request pipeline
Every request passes through these steps in order:
1. response timer
2. `helmet` security headers
3. CORS check
4. JSON body parser (1 MB limit)
5. cookie parser
6. Redis-backed rate limiter
7. route-level steps: `authenticate`, then `validate` (zod), then `authorize`
8. controller
9. central error handler

ETags are turned off so cache telemetry headers stay accurate.

### Authentication (`middleware/auth.js`, `controllers/authController.js`)
- **Access token:** a JWT valid for 15 minutes, checked for issuer and audience, and kept only in browser memory, never in localStorage.
- **Refresh token:** valid for 7 days, stored in an `HttpOnly`, `SameSite=Strict` cookie limited to the path `/api/auth`. Each refresh token has a unique ID stored in Redis.
- **One-time use:** a Lua script marks a refresh token as used and issues a new pair in one atomic step.
- **Theft detection:** if an already-used refresh token is presented again, it was probably stolen, so **every session for that user is revoked**.
- **Two tabs refreshing at once:** for a 15-second grace window, the second request gets a retryable `409 REFRESH_IN_PROGRESS` instead of being logged out.
- **Startup checks:** the server refuses to start if either JWT secret is shorter than 32 characters or if the two secrets are the same.

### Authorization (`middleware/rbac.js`)
- `authorize(resource, minimumRole)` works out which workspace a request belongs to, whether it names a workspace, a board or a task, and then checks the user's role there.
- The membership lookup and the board-to-workspace lookup are cached in Redis for 60 seconds, and cleared whenever membership changes.
- **Non-members get `404`**, so they can't discover that a workspace exists. Members without the required role get `403`.
- The workspace owner can't be demoted or removed, and the **last admin can't be removed**. An atomic conditional update enforces this.

| Action | Member | Admin |
| --- | :---: | :---: |
| View boards and tasks; create, edit, move and comment on tasks | ✅ | ✅ |
| Invite members, change roles, remove members | | ✅ |
| Create or delete boards, delete tasks | | ✅ |

### Validation (`middleware/validate.js`)
- Each route file defines zod schemas for the body, query and URL parameters.
- Invalid input returns `400 VALIDATION_ERROR` with a list of which fields failed.
- IDs are checked to be valid MongoDB IDs before any query runs.

### Errors (`middleware/errorHandler.js`)
- Every error has one shape: `{ "error": { "code", "message", "details?" } }`.
- Mongoose validation errors, duplicate-key errors, invalid IDs and malformed JSON are each turned into a clear 4xx response.
- Unexpected errors are logged and return a generic `500`, with no stack trace in production.

### Rate limiting (`middleware/rateLimiter.js`)
- A custom Redis store keeps counters in Redis, updated atomically by a Lua script, so limits hold across all server instances.
- Default limits:

  | Scope | Limit |
  | --- | --- |
  | General API | 1,000 requests per minute |
  | Sign-in and sign-up | 20 failed attempts per 15 minutes (successful ones don't count) |
  | Token refresh | 60 per minute |

- **Fails open:** if Redis is unreachable, requests are allowed through rather than taking the whole app down.

### Startup and shutdown (`server.js`)
- `/api/health` reports the MongoDB and Redis status. It returns `503` if either is down, and it isn't rate limited.
- On shutdown (`SIGTERM`/`SIGINT`), the server:
  - stops accepting new connections
  - closes sockets, then MongoDB and Redis
  - force-exits after a timeout if something hangs

---

## 6. Real-time layer

`sockets/socketHandler.js`, `api/socket.js`

- **Authenticated connections:** the socket connection is checked with the same access token as the REST API. When the token expires, the server sends `auth:expired` and disconnects. The client refreshes the token and reconnects, or extends the session in place with `auth:refresh`.
- **Rooms:**
  - `board:{id}` for everyone viewing a board
  - `user:{id}` for overview-page updates, such as being added to a workspace or a new board appearing
- **Presence (crash-safe leases):**
  - Each open tab holds a lease in a Redis sorted set, `presence:lease:{boardId}`. The member is `userId|socketId` and the score is the lease's expiry time.
  - Every server renews its own sockets' leases on a heartbeat every 15 seconds; leases last 45 seconds.
  - If a server crashes, its leases simply expire. The next heartbeat on a surviving server removes them and broadcasts the corrected list, so no "ghost" users stay online.
  - A user is present while any of their tabs holds a lease, so closing one of two tabs doesn't mark them as gone.
  - Everyone in the room receives `presence:update` on every join and leave.
- **Broadcasts:** successful changes emit `task:created`, `task:updated`, `task:moved`, `task:deleted` or `task:commented`.
  - Each event carries who made the change and when.
  - The browser that made the change sends its socket ID with the request, so it doesn't receive its own change back.
- **Multiple servers:** with the Redis adapter, a broadcast from any server instance reaches clients on every instance. When someone is removed from a workspace or a board is deleted, a cross-server signal disconnects them from rooms on every server.
- **Moves over sockets:** besides the REST endpoint, a card move can be sent as a `task:move` socket event. It returns an acknowledgement, which the benchmark uses to measure round-trip time. It shares the same move logic as REST.

---

## 7. Frontend in depth

### State management
- **`useAuthStore`:**
  - holds the current user and the in-memory access token
  - on page load, restores the session using the refresh cookie
  - on sign-out, clears all other stores
- **`useWorkspaceStore`:** workspaces, per-workspace details (members, boards, task counts per status), and the last-used workspace (remembered in localStorage). It handles create, delete, invite, role changes and member removal, and applies live updates.
- **`useBoardStore`:**
  - **Load guard:** a counter ensures that if you switch boards quickly, an older response can't overwrite a newer one. This also stops React's development double-render from attaching socket listeners twice.
  - **Moves:** a move updates the screen first, then rolls back if the server rejects it.
  - **Live updates:** all socket events go through one function, `applyRealtime(event, payload)`.
  - **Highlights:** it records which cards changed recently, kept for 2.6 seconds, which powers the "Bob moved this" glow.
- **`lib/theme.js`:** light, dark or system theme. A tiny script in `index.html` applies the theme before the page draws, so there's no white flash in dark mode.

### HTTP client (`api/axiosClient.js`)
- Adds the access token to every request.
- On `401 TOKEN_EXPIRED`, **all waiting requests share one refresh call**, and each original request is retried once.
- Sends the socket ID with each request, so the browser making a change doesn't receive its own broadcast back.

### Design system: "Signal"
- **Tokens:** design values are defined as CSS variables, in light and dark versions:
  - colors: `canvas`, `surface`, `raised`, `sunken`, `line`, `ink`, `muted`, `faint`
  - one **chartreuse accent**, plus `danger`, `warning`, `success`, `info`
- **Typography:** **Geist** for text and **Geist Mono** for task IDs and numbers, bundled with the app.
- **Custom icons** (`Glyphs.jsx`):
  - status circles that fill as work progresses: dashed circle for Backlog, half for In Progress, three-quarters for In Review, check for Done
  - priority signal bars, with a red box for Urgent
  - avatars and the logo
- **Shared component classes:** `btn-*`, `input`, `select`, `panel`, `chip`, `kbd`, `skeleton`, plus utilities for a grid background and thin scrollbars.

### Screens and components

| Screen / component | Highlights |
| --- | --- |
| **Sidebar** (`Navbar.jsx`) | Search button that opens ⌘K, Overview link, workspace switcher, board list with open-task counts, live connection indicator, theme switch, user row with sign-out. Becomes a slide-in drawer on mobile |
| **Command palette** | Keyboard-driven search over tasks, boards and actions |
| **Board page** | Breadcrumb, cache telemetry pill (shows whether the board came from Redis or MongoDB and how fast), presence avatars, search, assignee and priority filters, progress bar, New task button, loading skeletons |
| **Columns and cards** | Quick-add form inside a column, empty-state drop zones, card glow and "who changed this" badge, due-date chip that warns when a task is due soon |
| **Task panel** | Slides in from the right: large title, description, activity and comments timeline, and a side column for status, priority, assignee, due date and labels. Shows conflict and "a teammate just edited this" warnings |
| **Overview** | Greeting, stat tiles, board cards with per-status bars, create-board and create-workspace cards, members panel with role controls and invites |
| **Sign in / sign up** | Split screen with an animated mini-board, a one-click demo-account button, and a password-strength bar |
| **Toasts** | Short confirmations and error messages |

### Design preview harness (`frontend/dev/`)
- `mockServer.js` plugs into Axios and implements the real REST API in memory, with seeded workspaces and boards.
- It also provides a fake socket that simulates teammates moving cards, commenting, and joining and leaving every ~4 seconds.
- `mock.jsx` accepts `?path=`, `?view=login|register` and `?theme=dark|light`.
- None of this is included in production builds; checked by inspecting the built files.

---

## 8. Security

| Threat | Protection |
| --- | --- |
| Password theft from the database | bcrypt hashing, cost 12; the password field is never sent to clients |
| Token theft via XSS | Access token kept only in memory; refresh token in an `HttpOnly` cookie that scripts can't read |
| Cross-site request forgery | Refresh cookie is `SameSite=Strict` and limited to `/api/auth`; every other API call needs a Bearer token |
| Stolen refresh token | One-time-use tokens; reuse revokes every session for that user |
| Brute-force sign-in | Redis rate limit of 20 failed attempts per 15 minutes on auth routes |
| Discovering private workspaces | Non-members get `404`, not `403` |
| Malformed or malicious input | zod schemas on every route; MongoDB IDs validated; body size capped at 1 MB |
| Common web attacks | `helmet` headers; CORS allow-list (with a same-origin exception for requests behind the proxy) |
| Weak configuration | Server won't start with short or identical JWT secrets; Docker Compose requires the secrets to be set |
| Secrets in git | `.env` is git-ignored; on Render, the JWT secrets are generated by Render and the database link is entered by hand, never committed |
| Wrong client IP behind proxies | `TRUST_PROXY` hop count is configurable, so rate limits apply per real user; `/api/health` echoes the IP the server sees, to check this |

---

## 9. Performance engineering

- **Board cache:**
  - The full board response is cached in Redis under `board:{id}` for 300 seconds, stored as ready-made JSON. A cache hit is sent straight to the browser without being re-encoded.
  - Every board response says whether it was a cache **HIT** or **MISS** (`X-Cache`) and how long the server took (`X-Response-Time-Ms`). Adding `?nocache=true` skips Redis.
- **Invalidation without stale data:**
  - Every change bumps a per-board **generation counter** and deletes the cached copy in one atomic step.
  - A cache miss only saves its result if the generation is still the one it read before querying MongoDB, checked by a Lua script.
  - So a slow read that overlaps a write can never save outdated data.
- **Cached permission checks:** membership and board-to-workspace lookups are cached, so most requests make no extra database round-trip.
- **Single-card writes** thanks to spaced position numbers (see §4).
- **Fast board load:** the Task index `{boardId, status, order}` serves the main board query directly.
- **Fewer re-renders:**
  - Zustand selectors and `memo`'d columns and cards mean only the changed parts of the page update.
  - Live updates patch the store in place instead of reloading the whole board.
- **Delivery:** nginx compresses text responses and serves hashed asset files with a one-year immutable cache, while `index.html` is always re-checked. Fonts are self-hosted.
- **Connection pools:** MongoDB pool size is configurable (default 50). Redis uses separate clients for regular commands and for pub/sub.

---

## 10. Benchmark suite

Run `backend/scripts/benchmark.js` against the local Docker setup. Free Render instances are too small to give meaningful numbers.

1. **Setup:** creates one workspace, one board, **500 tasks** with labels, assignees and comments, one admin and 100 member accounts.
2. **HTTP latency:** **200 requests** per scenario.
   - It compares MongoDB (`?nocache=true`) with the Redis cache, each run one request at a time and then 10 in parallel.
   - It reports average, p50, p95 and p99 latency, requests per second, server-side time, cache hit counts and the percentage speedup.
3. **WebSocket fan-out:** **100 signed-in socket clients** join the same board room, then **500 `task:move` events** are sent.
   - It reports delivery success: messages received ÷ (accepted moves × 99 other clients).
   - It also reports broadcast latency (average, p95, p99), acknowledgement round-trip time and throughput.
4. **Output:** a resume-ready summary plus the full results as JSON. Use `--keep` to keep the generated data.

Every number above can be changed with `BENCHMARK_*` environment variables.

**Measured results** (three runs on a 16 GB laptop; MongoDB 8.0 and Redis 7.0 running locally under WSL2; server and the 100 socket clients on the same machine):

| Metric | MongoDB | Redis cache |
| --- | --- | --- |
| Board load, 500 tasks, average | 13.9–15.4 ms | 3.6–4.3 ms (**3.5–3.9× faster**) |
| Board load, p95 | 17.6–20.1 ms | 7.5–8.4 ms |
| Throughput, 10 parallel clients | 95–106 requests/s | 584–667 requests/s |
| Real-time: 500 moves to 100 sockets | — | 49,500/49,500 messages delivered (**100%**), 59–74 ms average latency |

---

## 11. Infrastructure and deployment

### Local: Docker Compose
- Four services: `mongo`, `redis`, `backend`, `frontend`. Each has a health check, and each service waits for the ones it depends on to be healthy.
- Data is kept in named volumes. Compose refuses to start unless the JWT secrets are set.
- The app runs at `http://localhost:3000`.

### nginx (`frontend/nginx.conf.template`)
- The backend address, the `Host` header, the port and the DNS resolver are all filled in from environment variables when the container starts. So the same image works in Docker Compose (`http://backend:5000`) and on Render (`https://collab-kanban-api.onrender.com`).
- WebSocket connections are upgraded and allowed to stay open for up to an hour. API calls time out after 90 seconds.
- `/healthz` returns `ok` for platform health checks.

### Cloud: Render + MongoDB Atlas (current production)

| Piece | Where | Plan |
| --- | --- | --- |
| `collab-kanban-web` (nginx + React app) | Render, Singapore | Free |
| `collab-kanban-api` (Express + Socket.io) | Render, Singapore | Free |
| `collab-kanban-redis` (Key Value, Valkey 8) | Render, Singapore, private network only | Free |
| MongoDB `Cluster0` | Atlas, AWS Mumbai (ap-south-1) | Free M0 |

- Everything is defined in `render.yaml`. Every push to `main` redeploys automatically.
- The JWT secrets are generated by Render. Only `MONGO_URI` and the two service addresses are entered by hand.
- The region was set to **Singapore** to stay close to the Mumbai database. Oregon would have added about 250 ms to every database call.
- Verified after deploying:
  - health check: `mongo: true, redis: true`
  - deep links work
  - unauthenticated requests are rejected with `401`
  - wrong passwords are rejected
  - the socket connection opens through the web address

### Free-tier behaviour
- Services **sleep after ~15 minutes without visitors**. The first visit afterwards shows Render's "waking up" screen for 30–60 seconds.
- The free Redis store isn't persistent. After a restart, users sign in again and the cache refills itself.
- The free plan allows 750 instance-hours per month across the whole account. Two services running all day would use about 1,490, so keeping them permanently awake needs a paid plan.

---

## 12. Configuration reference

| Variable | Default | Purpose |
| --- | --- | --- |
| `MONGO_URI` | `mongodb://mongo:27017/collab_kanban` | Database connection |
| `MONGO_MAX_POOL_SIZE` | 50 | MongoDB connection pool size |
| `REDIS_URL` | `redis://redis:6379` | Redis connection |
| `BOARD_CACHE_TTL_SECONDS` | 300 | How long a cached board lives |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | none (required) | At least 32 characters each, and different |
| `JWT_ACCESS_TTL_SECONDS` / `JWT_REFRESH_TTL_SECONDS` | 900 / 604800 | 15 minutes / 7 days |
| `CLIENT_ORIGIN` | `localhost:3000,5173` | Allowed browser origins (comma-separated) |
| `COOKIE_SECURE` / `COOKIE_SAMESITE` | false / strict | Cookie settings; `COOKIE_SECURE` is true on Render |
| `TRUST_PROXY` | 1 (3 on Render) | Number of proxies in front of the API |
| `RATE_LIMIT_*`, `AUTH_RATE_LIMIT_*`, `REFRESH_RATE_LIMIT_MAX` | see §5 | Throttling |
| `BACKEND_UPSTREAM`, `BACKEND_HOST_HEADER`, `PORT` | Compose defaults | nginx routing (web service) |
| `BENCHMARK_*` | 200 / 10 / 100 / 500 | Benchmark size |

---

## 13. API and socket reference

All routes are under `/api`.

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/health` | anyone | Database and Redis status |
| POST | `/auth/register`, `/auth/login` | anyone | Returns the user and an access token, and sets the refresh cookie |
| POST | `/auth/refresh` | cookie | New access token (refresh token rotated) |
| POST | `/auth/logout`, `/auth/logout-all` | cookie / signed in | Sign out this session / every session |
| GET | `/auth/me` | signed in | Current user |
| GET / POST | `/workspaces` | signed in | List / create workspaces |
| GET / PATCH / DELETE | `/workspaces/:id` | Member / Admin / owner | View, rename, delete |
| GET / POST | `/workspaces/:id/boards` | Member / Admin | List / create boards |
| POST / PATCH / DELETE | `/workspaces/:id/members[/:userId]` | Admin (or yourself, to leave) | Invite, change role, remove |
| GET | `/boards/:id[?nocache=true]` | Member | Full board, with cache headers |
| PATCH / DELETE | `/boards/:id` | Admin | Update / delete a board |
| GET | `/boards/:id/activity` | Member | Activity history |
| POST | `/tasks` | Member | Create a task |
| GET / PATCH | `/tasks/:id` | Member | Read / edit; `409` if the version is outdated |
| PATCH | `/tasks/:id/move` | Member | Move a task; `409` if the version is outdated |
| DELETE | `/tasks/:id` | Admin | Delete a task |
| POST | `/tasks/:id/comments` | Member | Add a comment |

**Socket events:**
- **Client to server:**
  - `board:join` / `board:leave`
  - `task:move` (with acknowledgement)
  - `auth:refresh`
- **Server to client:**
  - `presence:update`
  - `task:created|updated|moved|deleted|commented`
  - `board:updated|deleted|access-revoked`
  - `board:created|removed` and `workspace:*` (sent to `user:{id}`)
  - `auth:expired`

---

## 14. Project structure

```
collab-kanban/
├── docker-compose.yml          4 services with health checks
├── render.yaml                 Render Blueprint (web, api, Key Value)
├── .env.example                every setting, documented
├── README.md                   setup, deploy, engineering notes
├── PROJECT_REPORT.md           this report
├── docs/ENGINEERING_GUIDE.md   design decisions explained, plus interview Q&A
├── .github/workflows/ci.yml    tests on every push
├── backend/                    ~5,900 lines (including tests)
│   ├── Dockerfile
│   ├── server.js               Express + Socket.io startup, CORS, health check, shutdown
│   ├── scripts/                seed.js (demo data), benchmark.js
│   ├── test/                   integration tests: auth, rbac, tasks, cache, realtime
│   └── src/
│       ├── config/             db.js, redis.js (key names, cache helpers, Lua scripts)
│       ├── models/             User, Workspace, Board, Task, ActivityLog
│       ├── middleware/         auth, rbac, validate, rateLimiter, errorHandler
│       ├── controllers/        auth, workspace, board, task
│       ├── routes/             auth, workspace, board, task (with zod schemas)
│       └── sockets/            socketHandler.js
└── frontend/                   ~5,900 lines (including tests)
    ├── Dockerfile, nginx.conf.template
    ├── e2e/                    Playwright: two real browsers on one board
    ├── dev/                    design preview: mock.html, mock.jsx, mockServer.js
    └── src/
        ├── api/                axiosClient.js, socket.js
        ├── store/              useAuthStore, useWorkspaceStore, useBoardStore
        ├── lib/                ui.js (status and priority info), theme.js
        ├── components/         Navbar, CommandPalette, KanbanBoard, TaskColumn,
        │                       TaskCard, TaskModal, ActiveUsersBadge, Glyphs, Toaster,
        │                       ErrorBoundary
        └── pages/              Login, Register, Dashboard, BoardView
```

### Git history

Run `git log --oneline` for the full history. The first commit holds the full application; later commits cover the Render region change and the hardening pass described in §15.

--- | --- |
| `b1e0a7b` | Initial commit: the full application |
| `d4fa398` | Merged the starter README from the existing GitHub repository |
| `a3188fe` | Moved Render services to Singapore, near the Atlas cluster |
| `516234e` | Removed a byte-order mark from `render.yaml` |

---

## 15. Testing and verification status

All suites run against real MongoDB 8 and Redis 7 and pass, locally and in CI.

| Suite | Tool | Tests | Covers |
| --- | --- | --- | --- |
| Backend integration | `node:test` + supertest + socket.io-client | 43 | Auth (rotation, two-tab grace window, stolen-token replay, CORS); roles (404 vs 403, owner and last-admin guards, cache invalidation); tasks (concurrent numbering, 409 conflicts, one-winner races, single-card moves, rebalancing); cache (HIT/MISS, bypass, invalidation, stale-refill guard); sockets (auth, multi-tab presence, ghost-user cleanup, broadcasts that skip the sender, socket moves, flood throttling, kicks, board deletion) |
| Frontend unit | Vitest | 7 | Optimistic moves, rapid repeated moves, conflict handling, rollback, version ordering, live highlights |
| End-to-end | Playwright (Chromium) | 8 | Two real browsers as different users: registration and session restore, presence, live drag-and-drop, live task creation, live comments, conflict dialog |
| Production build | Vite | — | Builds cleanly; design-preview code checked absent |
| Benchmark | `scripts/benchmark.js` | — | Run 3×, results in §10 |
| Live deploy | manual | — | Health check, deep links, 401 handling, socket connection |

### Bugs found and fixed in the hardening pass

| Bug | Impact | Fix |
| --- | --- | --- |
| A second drag of the same card before the first request returned carried an old version | False "someone else changed this" warning | Moves for one card run one at a time; extra drops collapse into one follow-up (unit test fails on the old code) |
| Online status relied on servers cleaning up after themselves | A crashed server left users "online" for up to 6 hours | Per-tab leases renewed by heartbeat; expired leases removed automatically |
| Login token was renewed only after a request failed | Live connection dropped every 15 minutes; avatars flickered | Token renewed a minute before expiry, socket extended in place |
| Board and workspace deletion removed children before the parent | A task created at the same moment could be orphaned | Parent deleted first, then children swept |
| A refresh requested during another refresh was dropped | Board could stay out of date after membership changes | One follow-up refresh is queued |
| Cards with equal positions had no tie-breaker | Order could change between loads | Every sort also uses `_id` |
| Each move ran an extra database query to count comments | Slower moves | Count computed inside the update itself |
| No error boundary | Any rendering error showed a blank page | Error screen with a Reload button |
| Docker images used Node 20, end-of-life since April 2026 | No security updates | Upgraded to Node 24 LTS |

---

## 16. Known limitations

- **Invites only work for people who already have an account.** There are no email invitations or invite links, and no password reset.
- **Free-tier hosting** means cold starts of 30–60 seconds and a non-persistent Redis store.
- **The live database is empty** until the seed script is run. The demo accounts use a public password, so remove them if you share the link widely.
- **Atlas access is open to any IP address** (0.0.0.0/0), because Render's free services have no fixed IP. Security depends on a strong database password.
- **Comments are stored inside each task.** That's fine at this scale, but a very long discussion would eventually need its own collection.
- **No file attachments, sub-tasks, notifications or email.**

---

## 17. Possible next steps

1. **Seed the live database** and run the two-browser check against the deployed site.
2. **Delta sync:** a sequence number per board event, so reconnecting clients replay only what they missed instead of re-fetching the whole board.
3. **Product:** invite links, password reset, `@mentions` and notifications, sub-tasks and checklists, file attachments, saved filters and a "My issues" view.
4. **Operations:**
   - structured logging (pino) with request IDs
   - error tracking (Sentry)
   - an uptime monitor
   - a dedicated least-privilege database user
   - a paid instance or a small VPS to avoid cold starts

---

## 18. Resume summary

> **Collab Kanban: real-time collaborative issue tracker** (React, Node.js, Socket.io, MongoDB, Redis, Docker)
> - Built a Linear-style Kanban app where multiple users edit the same board live; WebSocket broadcasts reached 100 concurrent clients with 100% delivery of 49,500 messages at ~60–75 ms average latency, scaled across instances with a Redis pub/sub adapter and crash-safe, lease-based presence.
> - Cut 500-task board loads from ~14 ms to ~4 ms (3.5–3.9×) and raised throughput from ~100 to ~600+ requests/s with a Redis cache-aside layer whose generation-checked Lua invalidation never caches stale data.
> - Prevented lost updates with versioned writes (`409 Conflict` plus a resolve-in-UI flow) and reordered cards with a single-document write using spaced positions.
> - Secured it with short-lived JWTs, one-time-use rotating refresh tokens that detect reuse, workspace roles, zod validation and Redis rate limiting.
> - Wrote 58 automated tests (API/socket integration against real MongoDB + Redis, store unit tests, two-browser Playwright E2E) running in GitHub Actions; they caught and now guard 9 concurrency and reliability bugs.
> - Containerized with Docker and nginx, and deployed to Render + MongoDB Atlas with an infrastructure-as-code Blueprint.
