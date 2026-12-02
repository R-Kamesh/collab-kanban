# Collab Kanban: Engineering Guide

This is the "why" behind the code: every major design decision, the problem it solves, the alternatives, and the questions an interviewer is likely to ask about it. Read it alongside the code; file references are given for each topic.

**Contents**

1. [The big picture](#1-the-big-picture)
2. [Authentication: JWTs and refresh-token rotation](#2-authentication-jwts-and-refresh-token-rotation)
3. [Authorization: workspace roles](#3-authorization-workspace-roles)
4. [Caching: Redis cache-aside without stale data](#4-caching-redis-cache-aside-without-stale-data)
5. [Concurrency: optimistic locking with versions](#5-concurrency-optimistic-locking-with-versions)
6. [Card ordering: fractional indexing](#6-card-ordering-fractional-indexing)
7. [Real-time: WebSockets, rooms and scaling out](#7-real-time-websockets-rooms-and-scaling-out)
8. [Presence: leases and heartbeats](#8-presence-leases-and-heartbeats)
9. [Frontend state: optimistic UI done safely](#9-frontend-state-optimistic-ui-done-safely)
10. [Testing strategy](#10-testing-strategy)
11. [Deployment](#11-deployment)
12. [Bugs found and fixed in the hardening pass](#12-bugs-found-and-fixed-in-the-hardening-pass)
13. [Interview questions and answers](#13-interview-questions-and-answers)
14. [What I would do next at scale](#14-what-i-would-do-next-at-scale)

---

## 1. The big picture

```
Browser ──HTTPS──▶ nginx (web) ──▶ Express API ──▶ MongoDB   (source of truth)
   ▲                  │                │  ▲
   └──WebSocket───────┘                ▼  │
                                  Redis (cache, presence, sessions, rate limits, pub/sub)
```

- **MongoDB is the source of truth.** Everything in Redis can be lost and rebuilt; that's why the free, non-persistent Render Key Value store is acceptable.
- **The browser talks to one origin.** nginx serves the React app *and* forwards `/api` and `/socket.io`. That's what lets the refresh cookie be `SameSite=Strict` (§2) and avoids cross-site cookie headaches.
- **The API is stateless.** No session lives in a server's memory. Any API instance can handle any request, and the Redis adapter (§7) delivers socket broadcasts across instances. This is the property that lets you scale horizontally.

**One request, end to end** (`PATCH /api/tasks/:id/move`):
1. A timer starts (`X-Response-Time-Ms`), then `helmet` and CORS run, and the JSON body is parsed.
2. The rate limiter checks a Redis counter for this IP.
3. `authenticate` verifies the JWT signature, expiry, issuer and audience.
4. `validate` checks body and params against a zod schema, turning bad input into `400` before any database work.
5. `authorize('task', MEMBER)` resolves the task's workspace and checks the caller's role (cached in Redis).
6. The controller does one conditional MongoDB update. On success it invalidates the board cache, records activity (fire-and-forget), and broadcasts to the board room.

---

## 2. Authentication: JWTs and refresh-token rotation

Files: `backend/src/middleware/auth.js`, `backend/src/controllers/authController.js`, `frontend/src/api/axiosClient.js`

### Two tokens, two jobs

| | Access token | Refresh token |
| --- | --- | --- |
| Lifetime | 15 minutes | 7 days |
| Where it lives | JavaScript memory only | `HttpOnly; SameSite=Strict; Path=/api/auth` cookie |
| Sent with | every API call (`Authorization: Bearer …`) | only `/api/auth/*` |
| Checked by | signature only (no database) | signature **plus** a Redis lookup |

**Why split them?** A JWT can't be revoked once issued, because servers check it without looking anything up. Keeping the access token short-lived limits the damage if one leaks. The refresh token *is* looked up in Redis, so it can be revoked, and it's sent rarely.

**Why memory and not localStorage?** Any script running on the page (an XSS bug, a compromised npm package) can read localStorage. Memory still isn't safe from XSS while the page is open, but the token disappears on reload. The refresh cookie is `HttpOnly`, so scripts can't read it at all.

**Why `SameSite=Strict` and `Path=/api/auth`?** The browser won't attach the cookie to requests started by other sites, which blocks CSRF. And because it's only sent to `/api/auth`, it never travels with ordinary API calls.

### Rotation and theft detection

Every refresh token has a unique ID (`jti`) stored in Redis as `refresh:{jti} → userId`. When it's used, a **Lua script** atomically:
1. reads the key,
2. renames it to `rotated:{userId}`, keeping it for 15 seconds, and
3. lets the server issue a brand-new token pair.

Lua scripts run atomically in Redis: no other command can run between the read and the write. Without that, two requests could both see the token as "active" and both get new sessions.

- **Theft detection:** if a token comes back after it was rotated and the 15-second window has passed, someone is replaying an old token. A legitimate client never does that, so the server revokes **every session** for that user. This is the refresh-token reuse detection recommended in the OAuth 2.0 Security Best Current Practice.
- **The grace window:** two tabs often refresh at the same moment. The loser gets `409 REFRESH_IN_PROGRESS` instead of being treated as a thief. It retries, and by then the browser holds the new cookie that the winner's response set.

### Client side

- **Single-flight refresh:** if five requests fail with `401` at once, they all wait for **one** refresh call, then each retries once. Without this, five refreshes would present the same one-time token, and four would look like theft.
- **Proactive renewal** (added in the hardening pass): the client decodes the token's `exp` and refreshes a minute early. Without it, the first request after 15 minutes fails and retries, and the server drops the socket at expiry, which makes avatars flicker. A refresh failure caused by the network is retried in 30 s; only a real `401` signs the user out.

### Other details worth knowing
- Passwords are hashed with **bcrypt, cost 12**. bcrypt is deliberately slow and salts each hash.
- On login with an unknown email, the server still runs a bcrypt comparison against a dummy hash, so the response time doesn't reveal which emails are registered (**user enumeration**). The error message is also identical.

---

## 3. Authorization: workspace roles

File: `backend/src/middleware/rbac.js`

- **One middleware for every resource.** `authorize(resource, minRole)` works out which workspace governs the request, whether the URL names a workspace, a board or a task, then compares the caller's role.
- **404, not 403, for outsiders.** A `403` would confirm the workspace exists. Members who lack a role do get `403`, because they already know it exists.
- **Roles cached in Redis for 60 s**, keyed `member:{workspaceId}:{userId}`. Every membership change deletes the key, so the cache doesn't delay revocation. The test `applies role changes immediately, despite the membership cache` proves it.
- **Last-admin guard without a race.** The naive version, "count admins, and if there's more than one, demote", has a race: two admins demote each other at the same moment and both see a count of 2. Instead, the condition goes into the update itself:

  ```js
  Workspace.updateOne(
    { _id, 'members.user': target, members: { $elemMatch: { user: { $ne: target }, role: 'ADMIN' } } },
    { $set: { 'members.$[t].role': 'MEMBER' } }, ...)
  ```

  MongoDB checks and applies the change atomically within the document. If no other admin exists, nothing matches, and the server returns `409 LAST_ADMIN`.

---

## 4. Caching: Redis cache-aside without stale data

Files: `backend/src/config/redis.js`, `backend/src/controllers/boardController.js`

### Pattern
**Cache-aside** (also called lazy loading): read from Redis first; on a miss, build the result from MongoDB and store it with a TTL (300 s). The alternative, **write-through**, updates the cache on every write. Write-through is harder here, because one write (a task move) would mean rebuilding a big board payload; deleting the cached copy is much cheaper.

### The race that naive cache-aside gets wrong

```
Reader R                         Writer W
──────────────────────────────── ────────────────────────────────
cache miss
read board from MongoDB (old)
                                 update task in MongoDB
                                 DELETE board:{id}
SET board:{id} = old payload  ◀── stale data cached for 5 minutes!
```

**The fix: a generation counter plus compare-and-set.**
- Each board has `boardgen:{id}`.
- **Writers** run `MULTI; INCR boardgen; UNLINK board; EXEC`. It's atomic, so no reader can see a half-finished invalidation.
- **Readers** fetch the payload and the generation in one `MGET`. After building from MongoDB, they call a Lua script: "SET the payload only if `boardgen` still equals the value I read". In the timeline above, W bumped the generation, so R's write is refused.

The test `never caches a payload that was built before a concurrent write` reproduces this exact timeline.

### Small things that matter
- **Pre-serialised JSON:** the cache stores the response as a string, so a HIT is written straight to the socket with no `JSON.parse`/`JSON.stringify`.
- **No ETags:** hashing a 100+ KB payload on every response costs time and adds nothing behind a cache.
- **`?nocache=true`** bypasses Redis entirely, so the benchmark measures MongoDB alone.
- **Cache errors never fail a request.** If Redis is down, reads fall back to MongoDB, and a failed invalidation is logged; the TTL bounds how stale data can get.

### Results
Board with 500 tasks: ~14 ms from MongoDB → ~4 ms from Redis. Throughput with 10 parallel clients: ~100 → ~600+ requests/s.

**An honest point for interviews:** at 500 tasks, MongoDB with a good index is already fast. The cache earns its place under concurrency (6× throughput), not on single-request latency.

---

## 5. Concurrency: optimistic locking with versions

File: `backend/src/controllers/taskController.js`

**The lost-update problem:** Alice and Bob both open task v3. Alice saves her change; Bob saves his a second later, overwriting Alice's without knowing it existed.

**Optimistic locking:** every task has an integer `version`. Every write is conditional:

```js
Task.findOneAndUpdate({ _id, version: clientVersion }, { $set: changes, $inc: { version: 1 } })
```

If someone else wrote first, the version no longer matches, nothing is updated, and the server returns `409 VERSION_CONFLICT` with the current task. The UI then offers "Overwrite with mine" (retry with the new version) or "Discard mine".

| Approach | How it works | Trade-off |
| --- | --- | --- |
| **Optimistic** (used here) | Detect conflicts at write time | No locks, so it scales; best when conflicts are rare |
| Pessimistic locking | Lock the task while someone edits it | Stale locks when people walk away, and it doesn't scale |
| Last-write-wins | Ignore conflicts | Silent data loss |
| CRDTs / operational transforms | Merge concurrent edits automatically | Right for Google-Docs-style text, overkill for task fields |

**Design detail:** comments don't bump the version. Adding a comment can't conflict with editing a title, so it shouldn't force anyone to resolve a conflict.

---

## 6. Card ordering: fractional indexing

File: `backend/src/models/Task.js`

- **The naive approach**, storing positions 0, 1, 2, …, means inserting a card at the top rewrites every card below it: many writes, and many version bumps that cause false conflicts.
- **Fractional indexing:** positions are spaced numbers (1024, 2048, 3072). Dropping a card between 1024 and 2048 gives it 1536. **One document changes.**
- **The catch:** floating-point numbers run out of precision after about 50 halvings. When the gap between two neighbours drops below about 2×10⁻⁶, the server **rebalances** that column back to 1024, 2048, … in one bulk write, bumps each re-spaced card's version, and broadcasts the new positions.
- **The alternative:** LexoRank (used by Jira) uses strings instead of floats, so precision never runs out. Floats with rebalancing are simpler and good enough at this scale.
- **Tie-breaking:** two cards created at the same instant can get the same position. Every sort now uses `{ order, _id }`, so ties resolve the same way everywhere (fixed in the hardening pass).

---

## 7. Real-time: WebSockets, rooms and scaling out

File: `backend/src/sockets/socketHandler.js`

### Why WebSockets
| | Polling | Server-Sent Events | WebSockets |
| --- | --- | --- | --- |
| Direction | client asks repeatedly | server → client | both ways |
| Latency | up to the polling interval | low | low |
| Fit here | wasteful | would work for broadcasts | broadcasts **and** the socket `task:move` with acknowledgements |

Socket.io adds automatic reconnection, acknowledgements (request/response over a socket), rooms, and a fallback to HTTP long-polling.

### Rooms
- `board:{id}`: everyone viewing a board. Writes broadcast here.
- `user:{id}`: one per user, for overview-page events such as "you were added to a workspace".
- **The sender is excluded:** the browser sends its socket ID in an `X-Socket-Id` header, and the server broadcasts with `.except(socketId)`. Otherwise the person who moved a card would receive their own change back.

### Scaling out: the Redis adapter
With two API servers, Alice might be connected to server 1 and Bob to server 2. A broadcast from server 1 wouldn't reach Bob. `@socket.io/redis-adapter` publishes every broadcast to Redis pub/sub, and every server delivers it to its own clients in that room. `serverSideEmit` uses the same channel for server-to-server commands, such as "kick this user from these boards" when they're removed from a workspace.

### Missed events
Socket.io doesn't replay events missed while disconnected. On reconnect, the client **re-fetches the board** (one HTTP call), then re-joins the room. That's simpler and more reliable than an event log, and fine at this scale.

### Abuse protection
Each socket has a **token bucket** for `task:move`: 30 tokens, refilled at 15 per second. A flood gets `RATE_LIMITED` acknowledgements instead of hammering MongoDB. The test `throttles a client that floods move events` checks this.

---

## 8. Presence: leases and heartbeats

**The original design** stored a Redis set of user IDs per board, plus a per-user connection count. It worked until a server crashed. Then its users' counts were never decremented, so they showed as "online" for up to 6 hours. That's the classic weakness of reference counting in a distributed system: a dead process can't release what it holds.

**The redesign (leases):**
- Key `presence:lease:{boardId}` is a **sorted set**. Each member is `userId|socketId`, one per open tab. The score is when the lease **expires**: now + 45 s.
- Every server runs a **heartbeat every 15 s** that renews the leases of *its own* sockets in one Redis pipeline. The `ZADD XX` flag means "only update existing entries", so a heartbeat can't bring back a lease that a kick or leave just removed.
- On the same heartbeat, it removes expired entries (`ZREMRANGEBYSCORE key -inf now`). If anything was removed, it broadcasts the corrected presence list.
- Reading presence means taking the unique user IDs with a live lease. A user with two tabs has two leases, so closing one tab doesn't make them vanish.

**Why it's crash-safe:** nothing depends on a server cleaning up after itself. A crashed server's leases simply stop being renewed and expire within 45 s. The test `removes ghost users left behind by a crashed server` plants a lease from a "dead" server and checks that the ghost disappears.

**Deployment detail:** the new key name (`presence:lease:` instead of `presence:board:`) is deliberate. The live Redis still held old keys of a different type (sets); writing a sorted set to the same name would fail with Redis's `WRONGTYPE` error. The old keys expire on their own.

The trade-off is the general lesson: leases trade a little extra Redis traffic for self-healing. The same idea appears in distributed locks, DHCP and Kubernetes node heartbeats.

---

## 9. Frontend state: optimistic UI done safely

File: `frontend/src/store/useBoardStore.js`

- **Optimistic updates:** a dragged card moves on screen immediately. If the server returns a conflict, the client adopts the server's copy and warns; if it returns another error, the card is put back exactly where it was.
- **Version-ordered merging:** live events and HTTP responses can arrive in any order. `upsertTasks` never lets a lower version overwrite a higher one, so out-of-order delivery can't move a card backwards.
- **The per-card move queue** (a bug fixed in the hardening pass):
  - **Bug:** drag a card, and drag it again before the first request returns. The second request carries the old version number, so the server rejects it with `409` and the user sees a false "someone else changed this" warning.
  - **Fix:** moves for one card run one at a time. Drops made in the meantime collapse into one follow-up carrying the version the server just returned. The card stays where the user last dropped it the whole time.
  - The unit test for this **fails on the old code and passes on the new**, which proves it guards the bug.
- **Load guard:** a `loadSeq` counter stops a slow response for board A from overwriting board B after you switch boards. It also stops React StrictMode's double mount from attaching socket listeners twice.
- **Refresh queueing:** a refresh requested while another is in flight used to be dropped, even though the in-flight one might predate the change. Now exactly one follow-up refresh runs.
- **Error boundary:** any render crash shows a "Something went wrong" screen with a Reload button instead of a blank page.

---

## 10. Testing strategy

| Layer | Tool | Count | Philosophy |
| --- | --- | --- | --- |
| API and socket integration | `node:test` + supertest + socket.io-client | 43 | Real MongoDB and Redis, real HTTP server on a random port, real sockets. Concurrency bugs (races, Lua atomicity, cache generations) don't show up against mocks |
| Store logic | Vitest | 7 | Network replaced with controllable promises, so the test decides exactly when each response arrives. That's how the rapid-move race is reproduced deterministically |
| End-to-end | Playwright | 8 | Two separate browser contexts (separate cookie jars, so two real users) on one board. Checks what a user would see: the card appears in the teammate's Done column, the conflict dialog shows up |

**Principles worth saying in an interview:**
- **Test the race, not just the happy path:** for example, two simultaneous edits must produce exactly one `200` and one `409`.
- **Prove a regression test works** by running it against the old code and watching it fail.
- **Isolate test data:** a separate database (`collab_kanban_test`) and Redis DB 15, wiped at the start of each test file.
- **CI runs everything** with MongoDB and Redis as GitHub Actions service containers, and checks that design-preview code never ships in the production build.

---

## 11. Deployment

- **Docker images:**
  - The backend is a multi-stage Node 24 Alpine image with production dependencies only, running as the non-root `node` user, with `tini` as PID 1 so `SIGTERM` reaches Node and graceful shutdown runs.
  - The frontend is built with Vite, then served by nginx with an env-templated config.
- **Graceful shutdown:** stop accepting connections, release presence leases, close sockets, then close Redis and MongoDB, with a forced exit after 10 s.
- **Health checks:** `/api/health` reports MongoDB and Redis status and returns `503` if either is down. Load balancers and Docker use it to route traffic only to healthy instances.
- **`TRUST_PROXY`:** behind nginx and Render's proxies, `req.ip` would otherwise be the proxy's address, and every user would share one rate-limit bucket. `/api/health` echoes `clientIp` so you can check it.
- **Render free tier:** services sleep after about 15 minutes idle, so the first request takes 30–60 s. Redis on the free tier isn't persistent, which is acceptable because only rebuildable data lives there.

---

## 12. Bugs found and fixed in the hardening pass

These were found by reading the code critically, then reproduced or locked down with tests. They make good interview stories: what was wrong, how it was found, how it was fixed.

| # | Bug | Impact | Fix | Test |
| --- | --- | --- | --- | --- |
| 1 | Rapid second drag sent a stale version | False "someone else changed this" warning | Per-card move queue that collapses drops | `useBoardStore.test.js`, fails on old code |
| 2 | Presence relied on cleanup; a crashed server left ghosts for up to 6 h | Wrong "who's online" list | Leases with heartbeat expiry (§8) | `removes ghost users…`, `keeps live users…` |
| 3 | Access token only renewed after a request failed | Socket dropped every 15 min, avatars flickered, extra failed request | Proactive refresh one minute before expiry | Socket `auth:refresh` test plus manual check |
| 4 | Board deleted tasks first, then the board | A task created in that gap could be orphaned | Delete the parent first, then sweep the children (same for workspaces) | `deleting a board removes its tasks` |
| 5 | A refresh requested during another was dropped | Board could stay stale after a membership change | Queue one follow-up refresh | Code review |
| 6 | Equal positions sorted unpredictably | Cards could swap places between loads | `_id` tie-breaker in every sort | Code review |
| 7 | Each move ran an extra aggregation just to count comments | One more database round trip per move | Compute the count in the update's own projection | `includes the comment count in move responses` |
| 8 | No error boundary | Any render error showed a blank white page | Top-level `ErrorBoundary` | — |
| 9 | Docker images pinned Node 20, end-of-life since April 2026 | No more security patches | Node 24 LTS | CI uses Node 24 |

---

## 13. Interview questions and answers

**"Why Redis-cache a board MongoDB returns in 14 ms?"**
Single-request latency isn't the main win: 14 ms → 4 ms is nice but not essential. The win is under load: with 10 concurrent clients, throughput went from about 100 to about 600+ requests/s, and p95 latency dropped from about 120 ms to about 30 ms. That's because a cache hit skips the populate and aggregation work. I'd also say plainly that at this scale the cache is partly a learning exercise, and I measured it rather than assuming it helps.

**"Walk me through the race the generation counter prevents."**
Draw the timeline from §4: a slow reader builds from old data, a writer invalidates, and the reader then caches old data for five minutes. The generation turns "store this" into "store this only if nothing changed since I started", checked atomically in Lua.

**"What happens to presence when a server crashes?"**
Its sockets' leases stop being renewed and expire within 45 seconds. The next heartbeat on any surviving server that has viewers on that board prunes them and broadcasts the corrected list. I changed to this design after realising the earlier reference-counting version would leave ghost users behind.

**"Why optimistic locking rather than locks?"**
Conflicts are rare, and locks would need lease management for people who open a task and walk away. Versions cost one integer and one condition in the update. Conflicts are surfaced to the user rather than hidden.

**"How do you scale this to 10 API servers?"**
- The API is already stateless, and the Redis adapter fans out broadcasts.
- I'd put sticky sessions on the load balancer for Socket.io's long-polling fallback, or allow WebSocket transport only.
- I'd move MongoDB to a replica set with reads on secondaries where slightly stale data is acceptable.
- I'd watch Redis pub/sub fan-out: every server receives every broadcast. Beyond that, the next step is sharded pub/sub (Redis 7 `SSUBSCRIBE`), which the adapter supports.

**"How is a stolen refresh token detected?"**
Rotation makes each token single-use. A replay of a used token outside the 15-second grace window can only be an attacker or a bug, so the server revokes every session for that user.

**"Why is the access token not in localStorage?"**
Any script running on the page can read localStorage. A memory-only token vanishes on reload, and the `HttpOnly` cookie restores the session without exposing anything to JavaScript.

**"How did you test real-time behaviour?"**
At three levels:
- **Socket integration tests** assert that teammates receive an event *and* that the sender does not.
- **A store unit test** controls exactly when each response arrives, to reproduce the rapid-move race.
- **Playwright** drives two real browsers and checks that a card dragged in one appears in the other's Done column.

**"What would you do differently?"**
- LexoRank-style string positions, to avoid rebalancing entirely.
- An event log with sequence numbers, so reconnecting clients replay only what they missed instead of re-fetching the board.
- Comments in their own collection once discussions get long.

---

## 14. What I would do next at scale

- **Observability:**
  - structured logs (pino) with request IDs that are also carried on socket events
  - OpenTelemetry traces across HTTP, Redis and MongoDB
  - dashboards for cache hit rate and broadcast latency
- **Delta sync:** a per-board sequence number on every event, so a reconnecting client asks "what happened since 1,042?" instead of re-fetching the board.
- **Background jobs:** move activity logging and email notifications to a queue (BullMQ on Redis).
- **Search:** a MongoDB Atlas Search index for task text.
- **Product:** email invites and password reset, @mentions with notifications, attachments on S3-compatible storage, and an audit export.
