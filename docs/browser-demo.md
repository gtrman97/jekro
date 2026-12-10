# Browser demo

Use Node 24 and Docker Compose v2. From the repository root:

```bash
npm ci
npm run dev
```

Open `http://127.0.0.1:5173` and select **Try Demo**. Startup waits for PostgreSQL,
builds the shared packages, runs migrations, and starts the API, worker and Vite.
Ctrl+C stops the application processes. PostgreSQL stays running. Run
`docker compose stop postgres` to stop it and preserve its volume.

Set `DATABASE_URL` to use an existing development database and skip Docker.
`PORT` and `JEKRO_WEB_PORT` override the default ports. The supervisor saves a
local JWT secret in the ignored `.env.dev-secret` file unless
`JEKRO_JWT_SECRET` is set. Set `JEKRO_DEMO_ENABLED=false` to disable demo sessions.

For individual starts, first build with `npm run typecheck` and apply
`node apps/api/scripts/migrate.mjs` with the intended `DATABASE_URL`. Use
`npm start -w @jekro/api`, `npm start -w @jekro/worker`, and
`npm run dev -w @jekro/web -- --host 127.0.0.1` in separate terminals.
Set the JWT secret and demo flag in the API terminal. The worker needs the
database URL. If the API port differs from 3000, set `JEKRO_API_TARGET` in
the Vite terminal.

## Governed status change

1. Open **Board**, select a ticket in **Open**, and select **Run Agent**.
2. Review the persisted **Open → In Progress** proposal. The ticket stays Open.
   Its card shows **Pending approval**, and Overview counts one pending approval.
3. Select **Approve proposal**. The approval binds the stored proposal hash and
   queues background execution. A fast worker may finish before the browser
   displays an intermediate state.
4. Verify **Executed**, the new status and version, and the proposal, approval,
   start, and success events in **Action history**. Check the board and Overview,
   then reload the ticket to verify persistence.

## Stale proposal

1. Run the scripted agent on another Open ticket and leave its proposal pending.
2. Open **Board** and drag the ticket to **In Review**, or use its move menu.
3. Open the ticket again. The proposal shows **Stale**, approval is disabled, and
   the ticket remains In Review. The board removes the actionable badge.
4. Overview still counts this unexpired `proposed` ledger record. The badge
   also checks the ticket version. The API independently rejects stale approval
   with `stale_proposal`, and no approval event or job is written for the rejection.

Use **Reset demo** and confirm to revoke the current session and open a clean
replacement workspace. New browser sessions are isolated. Reset retains old
ledger records and revokes the old workspace's agent grants.

Screenshots from the running demo are in [Browser workflow screenshots](screenshots/browser-agent-workflow/).

`npm run build -w @jekro/web` produces `apps/web/dist`.
`npm exec -w @jekro/web -- vite preview` serves that build locally, with
the same API proxy as Vite development. For hosting, serve the compiled app
and API on the same HTTPS origin. Forward `/api/*` to Express with the
`/api` prefix removed and serve the app's HTML for browser routes.
Vite is a development and local verification tool.

## Board controls

Drag using the handle on a card. The whole destination column accepts the
drop, including when it is empty. On a touch screen, use the handle to drag
and swipe the board between columns using the space outside a handle. For a
keyboard drag, focus the handle, press Space or Enter, choose a column with
Left or Right, then press Space or Enter to drop. Escape cancels the drag.
Use the card's **Move ticket** menu for another way to change status. The
card title opens the ticket detail. Narrow screens scroll within the board.

While the status request is pending, the board displays progress and keeps
the last confirmed status visible. The next project read refreshes the
board, Overview, ticket list, and any cached ticket detail. If another
writer made a change first, review the refreshed ticket before trying
again. Dropping a ticket in the original column sends no request.
The board uses the project overview's 100-ticket limit. Column counts
include every ticket and the board indicates when some cards are omitted.

To verify the flow, move a ticket, reload the board, and compare the
Overview counts and ticket detail version. Move the last Done ticket out of
that column and drag a ticket into the empty column. Try the keyboard and
menu controls, both appearance modes, and a narrow viewport. To verify
conflict recovery, open the same demo session in a duplicated tab, move a
ticket in one tab, then submit its older version from the other tab before
that tab refreshes. Reset the demo and confirm that the original counts are
restored in the new workspace.

## Session lifecycle and reset

`JEKRO_DEMO_ENABLED=true` enables the demo endpoints and accepts demo JWTs.
The default is disabled. Use a dedicated database and a server-only
`JEKRO_JWT_SECRET` of at least 32 bytes. Migration `0008_demo_workspaces`
adds the demo registry. Apply it before starting the updated API. Migration `0009_index_ticket_actions` adds an index for bounded ticket proposal reads.
Both changes are additive. For an application rollback, disable the demo and retain the
migration and its records.

Provisioning runs in one transaction. It creates a new project, a unique
human subject with Manager membership, eight tickets, and an active scripted
agent principal with a `set_status` grant. The browser receives a signed
human bearer JWT scoped to the new project, with a matching one-hour
expiration in PostgreSQL. Project routes check both the claim and membership.
The browser keeps the session in tab-scoped session storage across reloads.
Treat the bearer as sensitive. JavaScript on the same origin can access it.
A duplicated tab can inherit the original tab's session. Use an independent
browser profile for a separate visitor.

Browser invocation requires the active demo reviewer and Manager or Admin access.
The API resolves the seeded agent and its `set_status` grant inside the ledger
transaction. No agent key is needed. The operator API remains available for
scoped credentials via the [authenticated workflow guide](authenticated-workflow.md).
Work already approved before natural session expiration may
finish. Reset removes the old reviewer's membership and deactivates its agents.
An effect that has already passed its locked authorization check can complete
before reset commits.

Reset requires the current demo reviewer token. It revokes that workspace and
provisions its replacement atomically. Failed resets leave the old session
usable until its original expiration. There is no arbitrary target project
argument. Expired demo projects without actions or agent keys are reclaimed
during subsequent provisioning. Projects with action records or operator keys
are retained to preserve the ledger and operator fixtures. Non-demo projects
never enter this cleanup path. For a full local reset, use a fresh disposable
database and apply migrations. The application has no database-wide reset.

A database advisory lock serializes provisioning and resets. The combined rate
limit is 20 new workspaces per rolling minute across API processes. At most
200 demo workspaces may be retained. Both limits are shared among visitors,
and sustained anonymous traffic can temporarily exhaust them. Put a public
deployment behind an ingress rate limiter and monitor capacity. Use a
dedicated demo database and plan its lifecycle before repeatedly provisioning
operator keys or creating ledger history. Interactive workspaces with proposals
count toward the 200-workspace cap even after reset or expiry. Repeated human
changes back to Open can create additional ticket versions and proposal records
within one session. Per-workspace execution capacity and a retention policy
for public deployments remain follow-ups.

## HTTP contracts

Paths below are direct Express paths. The browser uses the same paths with
an added `/api` prefix at its origin.

| Method and path | Response |
| --- | --- |
| `GET /demo` | `200 {"enabled":true}` when enabled. |
| `POST /demo/session` | `201 {token, projectId, expiresAt}` for a new session. |
| `POST /demo/reset` | Same response as provisioning. Requires the current demo Bearer token. |
| `GET /projects/:projectId` | Human membership required. Returns project ID and name, up to 100 tickets sorted by title and ID, all ticket counts by status, up to 100 active agents with grants, pending approval count, `mayApprove` and `mayUpdateTickets`. Zero-count statuses may be absent. |
| `GET /projects/:projectId/tickets/:ticketId` | Existing project-scoped ticket detail contract. |
| `GET /projects/:projectId/tickets/:ticketId/agent-workflow` | Human project membership required. Returns a ticket snapshot, the active demo agent when available, and up to 10 newest status proposals with their persisted payload, preview, hash, state, expiry, and job status. |
| `POST /projects/:projectId/tickets/:ticketId/run-demo-agent` | Requires an active demo reviewer with approval access and JSON `{"expectedVersion":1}`. Returns the ledger proposal and its Location. |
| `POST /projects/:projectId/actions/:actionId/approve` | Existing hash-bound approval with JSON `{"payloadHash":"…"}`. Approval and job enqueue commit together. |
| `GET /projects/:projectId/tickets/:ticketId/history?recent=true` | Returns the 100 newest persisted events and a `hasMore` flag; the existing ascending cursor mode remains available. |
| `PATCH /projects/:projectId/tickets/:ticketId/status` | Accepts `{"status":"in_review","expectedVersion":1}` as JSON and returns the persisted `{id,title,status,version}`. |

The invocation key is derived from ticket ID and expected version within the
project and scripted agent scope. Concurrent submissions and retries of that
version return the original proposal, including after execution. A new version
can be proposed only while the ticket is Open. The ledger still locks and
validates the target and rejects a stale new proposal. Repeat approval can
return `not_pending` after the first approval commits; it cannot enqueue a
second job. The UI refreshes persisted state after mutation failures.

The browser polls approved work every two seconds for up to two minutes from
approval. A delayed job can be checked with **Check status**, by returning to
the ticket, or by reloading. History refreshes the newest page each time so
events whose IDs were allocated before a later commit can still appear.
Execution start may only be visible in history if the worker completes between
polls. Policy changes and general stale proposal lifecycle management are
outside the demo.

Demo provisioning and reset endpoints return 404 when disabled. Existing
demo tokens are rejected when the demo is disabled. Demo provisioning and reset requests require
`Content-Type: application/json` and take no body. The API provides no
cross-origin grants. Missing or invalid authentication returns 401, forbidden
scope returns 403, and non-JSON demo POST requests return 415. Provisioning
returns 429 with `Retry-After` at the burst limit and 503 at the workspace cap.
Session and authenticated project responses use `Cache-Control: no-store`.

Admin, Manager, and Developer project members can PATCH a status. The API
derives the actor from the verified human JWT and rechecks membership in
the write transaction. Demo status changes also lock and validate the
demo session against reset. Agents, Submitters, and callers outside the
project receive 403. A ticket ID outside the URL project returns 404 to an
authorized caller. An invalid request body returns 400, a non-JSON
content type returns 415, and a stale version returns 409. Sending the
current status with the current version returns the current ticket unchanged.

A changed status advances the version exactly once. The edit and version
check share a PostgreSQL row lock with strict ledger operations. If the human
edit wins the lock first, approval of an older strict proposal returns
`stale_proposal` and leaves it pending without a job. A strict proposal already
approved against the older version is subject to the worker's existing
execution-time staleness check.

## Browser dependencies and checks

React and Vite implement the documented browser stack. Material UI and its
Emotion peer dependencies supply controls, modal dialogs and consistent icons.
TanStack Query manages server state and cancels obsolete reads. React Router
provides direct links to implemented screens. `@dnd-kit/core` supplies
pointer and keyboard sensors, droppable columns, and live-region announcements
on React 19. Its primitives cover column-to-column movement without a
sorting package. Frontend unit tests use Node's test runner for sessions,
counts, board grouping, and version-bound movement. The PostgreSQL demo
integration test proposes a change as an agent, moves the ticket as the
human reviewer, then verifies that approval returns `stale_proposal` and
the worker has no effect to run.

With the local disposable demo API and Vite server running, run
`npm run test:browser -w @jekro/web`. Set `JEKRO_CHROMIUM_PATH` to an
existing Chromium executable, or install Playwright's Chromium with
`npm exec -w @jekro/web -- playwright-core install chromium`.
Use `JEKRO_BROWSER_URL` if the app is served on a different local URL.
The browser tests create and reset their own demo workspaces. To assert the
worker delay deterministically on a disposable database, leave the standalone
worker stopped and set `JEKRO_BROWSER_WORKER_DATABASE_URL` to the same URL as
the running API. The workflow test starts the actual worker after asserting
the queued state, then stops it on completion. Set `JEKRO_WORKFLOW_SCREENSHOTS`
to an absolute output directory to capture screenshots during the browser suite.

Run `npm run typecheck`, `npm run lint`, `npm test`,
`npm run test:integration`, and `npm run build -w @jekro/web`. See the
[README](../README.md#database-verification) for disposable database setup.

## Appearance

The sun/moon control is available on the welcome screen and in the
workspace toolbar. It starts in system mode and follows OS appearance changes
until a visitor picks light or dark. The explicit choice is saved under
`jekro-appearance` in local storage, separate from the demo session. Clearing
that key and reloading restores system mode. If storage is blocked, the
control still works for the current page.

[theme.ts](../apps/web/src/theme.ts) defines the Material UI color schemes.
The foundational colors are deep navy `#102A43`, ocean blue `#2859A5`,
bright blue `#2476B5`, ocean teal `#098E9E`, brand teal `#0DB5A4`, ice blue
`#EAF4FA`, midnight `#101827`, and slate `#1E293B`. Each scheme pairs
surface, text, border, focus, and status colors for its background. The
project header uses the shared blue-to-teal gradient with a navy tint for
white text contrast.

Use Material UI palette roles for controls, alerts, dialogs, and loading
indicators. For custom CSS, consume the same generated variables
(`--mui-palette-background-paper`, `--mui-palette-text-secondary`, and
`--mui-palette-divider`, for example). Use the `jekro` palette for navigation,
ticket status, agent and approval surfaces, and branded accents. Pair ticket
status colors with their text labels and use the shared focus ring for
keyboard interactions.

Vite injects Material UI's appearance initializer into the HTML so the
stored mode can apply before React starts. The initial page background also
follows the system when storage is unavailable.
