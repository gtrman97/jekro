# Browser demo

Use Node 24 and a disposable PostgreSQL database. Run these commands from the
repository root:

```bash
npm ci
npm run typecheck
docker compose up -d --wait
export DATABASE_URL=postgresql://jekro:jekro_dev_password@127.0.0.1:5435/jekro
export JEKRO_JWT_SECRET="$(openssl rand -hex 32)"
export JEKRO_DEMO_ENABLED=true
node apps/api/scripts/migrate.mjs
npm start -w @jekro/api
```

In a second terminal, run `npm run dev -w @jekro/web` and open
`http://localhost:5173`. Select **Try Demo**, open the ticket list, and select
an issue to see its persisted status and version. The Overview shows persisted
status totals, active agent grants, and the count of unexpired proposals awaiting
approval. The initial approval count is zero. Compare a second independent
browser profile to verify that it starts a separate sample. Use **Reset demo**
to replace the current workspace and return to the Overview.

`npm run build -w @jekro/web` produces `apps/web/dist`.
`npm exec -w @jekro/web -- vite preview` serves that build locally, with
the same API proxy as Vite development. For hosting, serve the compiled app
and API on the same HTTPS origin. Forward `/api/*` to Express with the
`/api` prefix removed and serve the app's HTML for browser routes.
Vite is a development and local verification tool.

## Session lifecycle and reset

`JEKRO_DEMO_ENABLED=true` enables the demo endpoints and accepts demo JWTs.
The default is disabled. Use a dedicated database and a server-only
`JEKRO_JWT_SECRET` of at least 32 bytes. Migration `0008_demo_workspaces`
adds the demo registry. Apply it before starting the updated API. The marker
table is additive. For an application rollback, disable the demo and retain the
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

Agent invocation is outside the browser demo. The seeded agent has no key by
default. To exercise the existing workflow as an operator, use the
[authenticated workflow guide](authenticated-workflow.md) for the API key
format and hashing. Insert only the resulting digest for the seeded agent's
project and agent IDs. Keep the raw credential in your terminal. Demo agent
keys require a live, enabled demo workspace. Run the worker separately for
approved actions. Work already approved before natural session expiration may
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
operator keys or creating ledger history.

## HTTP contracts

Paths below are direct Express paths. The browser uses the same paths with
an added `/api` prefix at its origin.

| Method and path | Response |
| --- | --- |
| `GET /demo` | `200 {"enabled":true}` when enabled. |
| `POST /demo/session` | `201 {token, projectId, expiresAt}` for a new session. |
| `POST /demo/reset` | Same response as provisioning. Requires the current demo Bearer token. |
| `GET /projects/:projectId` | Human membership required. Returns project ID and name, up to 100 tickets sorted by title and ID, all ticket counts by status, up to 100 active agents with grants, pending approval count and `mayApprove`. Zero-count statuses may be absent. |
| `GET /projects/:projectId/tickets/:ticketId` | Existing project-scoped ticket detail contract. |

Demo endpoints return 404 when disabled. Demo POST requests require
`Content-Type: application/json` and take no body. The API provides no
cross-origin grants. Missing or invalid authentication returns 401, forbidden
scope returns 403, and non-JSON demo POST requests return 415. Provisioning
returns 429 with `Retry-After` at the burst limit and 503 at the workspace cap.
Session and authenticated project responses use `Cache-Control: no-store`.

## Browser dependencies and checks

React and Vite implement the documented browser stack. Material UI and its
Emotion peer dependencies supply controls, modal dialogs and consistent icons.
TanStack Query manages server state and cancels obsolete reads. React Router
provides direct links to implemented screens. No charting or drag-and-drop
library is needed for this slice. Frontend unit tests use Node's existing test
runner for session persistence and status summaries.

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
