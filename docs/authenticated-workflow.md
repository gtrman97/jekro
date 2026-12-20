# Authenticated internal action workflow

The API reads project roles from PostgreSQL using the subject of a verified
human JWT. Agents authenticate with revocable project API keys and need an
explicit grant for each action type. Admins and Managers may approve. The API generates
the preview from the ticket and derives the proposer and approver from their
credentials. Approval accepts the hash shown on the proposal. The ledger
checks the hash and ticket version and commits the approval event and job
together. Before approval and execution the ledger compares the proposing
agent, hash, base version and staleness rule with the first recorded proposal
event. Missing or inconsistent evidence prevents execution. Submit a fresh
proposal with a new idempotency key after resolving the discrepancy.
The worker applies the effect and records the result in one transaction.

## HTTP contract

All paths below are relative to `/projects/:projectId`. Use
`Authorization: Bearer <credential>` and `Content-Type: application/json` for request
bodies. Agents can read tickets with a supported grant. Their action and event reads
are limited to their granted action types.

| Method and path | Request and response |
| --- | --- |
| `GET /` | Human members only. Returns the project overview and dashboard counts. See the [browser demo contract](browser-demo.md#http-contracts). |
| `GET /tickets/:ticketId` | Returns the ticket's ID, title, description, acceptanceCriteria, status, priority and version. |
| `POST /actions` | Agent only. Send an `Idempotency-Key` header (1–128 visible ASCII characters) and `{"actionType":"set_status","ticketId":"…","baseVersion":1,"payload":{"status":"in_progress"}}`. Returns the action ID, state, payload hash, base version and timestamps, with a `Location` header. Repeat the same body and key to retrieve the original action even after execution. |
| `GET /actions/:actionId` | Returns the stored payload, preview, payload hash, base version, proposer ID, state and execution result. The preview has the shape `{"status":{"from":"open","to":"in_progress"}}`. |
| `POST /actions/:actionId/approve` | Admin or Manager only. Send `{"payloadHash":"…"}` using the reviewed action's hash. Returns the approved action. A repeated approval returns 409 and creates no additional job. |
| `GET /tickets/:ticketId/history?after=<cursor>` | Returns up to 100 events in ascending event ID order with actor, transition, details and successful execution result. Omit `after` for the first page and use `nextCursor` for the following page when present. |

The same proposal endpoint supports six Class A actions. In projects created
through the API, policy `m1-low-risk` version 1 approves status, priority,
assignment and comment. Migration 0015 preserves manual review in existing
and seeded demo projects. Closing and child creation always need a person.
Policy decisions run inside the proposal transaction. Each decision checks
the grant and reviewed hash before writing the event and any job.

Reviewers can page through current proposals at
`GET /actions?state=proposed&after=<last ID>` (omit after initially).
`POST /actions/:actionId/reject` takes the same hash as approval. A rejection
records the reviewer and never enqueues work.

| Action | Payload | Review and execution |
| --- | --- | --- |
| `assign_ticket` | `{"assignee":{"kind":"user","id":"…"}}` | Use a project member or an active project agent with a supported grant (`kind: agent`). Strict version and locked assignee checks. |
| `close_ticket` | `{"reason":"Suspected duplicate"}` | Strict change to Done with a reason. Status proposals cannot set Done. |
| `create_subticket` | `{"title":"Verify reproduction"}` | Creates one Open child under the target. Later parent edits do not invalidate it. |
| `set_status` | `{"status":"in_progress"}` | Preview shows old and new status. Approval and execution check the ticket version. |
| `set_priority` | `{"priority":"high"}` | Accepts `low`, `normal`, `high`, and `urgent`. Preview shows old and new priority. Approval and execution check the ticket version. |
| `add_comment` | `{"body":"Confirm customer impact."}` | Preview shows the exact nonblank comment, up to 2,000 UTF-16 code units. Proposing requires the current ticket version. Once proposed, the comment can be approved and appended across later ticket changes. The effect leaves the version intact. |

Success responses use 200. Missing or invalid credentials return 401. Project
or capability denials return 403. Resource IDs absent from the selected project
return 404. Conflict responses include a machine-readable `code` for cases such
as `proposal_changed`, `stale_proposal`, `proposal_expired`, and
`idempotency_conflict`. Invalid request data returns 400.

## Run locally

Use Node 24 and a disposable PostgreSQL database. Set `DATABASE_URL`, run
`npm ci`, `npm run typecheck`, and `node apps/api/scripts/migrate.mjs` from the
repository root. The seed below uses Bash, PostgreSQL's `psql`, OpenSSL, curl
and jq. Each run creates a fresh project and Open ticket.

```bash
export JEKRO_JWT_SECRET="$(openssl rand -hex 32)"
export REVIEWER_ID="$(node -e 'console.log(crypto.randomUUID())')"
AGENT_KEY="$(node -e 'console.log("jekro_" + require("node:crypto").randomBytes(32).toString("base64url"))')"
AGENT_HASH="$(printf '%s' "$AGENT_KEY" | openssl dgst -sha256 -r | cut -d' ' -f1)"
read -r PROJECT_ID TICKET_ID < <(
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -Aqt -F ' ' \
    -v reviewer="$REVIEWER_ID" -v key_hash="$AGENT_HASH" <<'SQL'
WITH p AS (
  INSERT INTO projects (name) VALUES ('Status demo') RETURNING id
), t AS (
  INSERT INTO tickets (project_id, title) SELECT id, 'Seeded issue' FROM p RETURNING id
), a AS (
  INSERT INTO agents (project_id, name, allowed_action_types)
  SELECT id, 'Scripted agent', ARRAY['set_status'] FROM p RETURNING id, project_id
), k AS (
  INSERT INTO agent_keys (key_hash, project_id, agent_id)
  SELECT :'key_hash', project_id, id FROM a RETURNING project_id
), m AS (
  INSERT INTO project_memberships (project_id, user_id, role)
  SELECT id, :'reviewer', 'manager' FROM p RETURNING project_id
)
SELECT p.id, t.id FROM p, t, k, m;
SQL
)
HUMAN_JWT="$(node --input-type=module -e '
  import { SignJWT } from "jose";
  console.log(await new SignJWT({}).setProtectedHeader({ alg: "HS256" })
    .setIssuer("jekro").setAudience("jekro-api").setSubject(process.env.REVIEWER_ID)
    .setExpirationTime("15m").sign(Buffer.from(process.env.JEKRO_JWT_SECRET)));
')"
```

Start the API with `npm start -w @jekro/api` in a shell with the exported
`DATABASE_URL` and `JEKRO_JWT_SECRET`. Run these commands from the seed shell:

```bash
PROJECT_URL="http://127.0.0.1:3000/projects/$PROJECT_ID"
PROPOSAL="$(jq -nc --arg ticket "$TICKET_ID" \
  '{actionType:"set_status",ticketId:$ticket,baseVersion:1,payload:{status:"in_progress"}}')"
ACTION_ID="$(curl -fsS "$PROJECT_URL/actions" \
  -H "Authorization: Bearer $AGENT_KEY" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-status-1' -d "$PROPOSAL" | jq -r .id)"
curl -fsS "$PROJECT_URL/tickets/$TICKET_ID" -H "Authorization: Bearer $HUMAN_JWT" | jq
REVIEW="$(curl -fsS "$PROJECT_URL/actions/$ACTION_ID" -H "Authorization: Bearer $HUMAN_JWT")"
printf '%s\n' "$REVIEW" | jq '{preview, payloadHash, proposerId, status}'
```

Confirm the ticket is still Open and review the diff before approving:

```bash
curl -fsS "$PROJECT_URL/actions/$ACTION_ID/approve" \
  -H "Authorization: Bearer $HUMAN_JWT" -H 'Content-Type: application/json' \
  -d "$(printf '%s' "$REVIEW" | jq -c '{payloadHash}')" | jq
```

Start the worker with `npm start -w @jekro/worker` using the same
`DATABASE_URL`. Once it processes the job, the ticket should have
`status: "in_progress"` and `version: 2`.

```bash
curl -fsS "$PROJECT_URL/tickets/$TICKET_ID" -H "Authorization: Bearer $HUMAN_JWT" | jq
curl -fsS "$PROJECT_URL/tickets/$TICKET_ID/history" -H "Authorization: Bearer $HUMAN_JWT" | jq
```

History should show proposal by the agent, approval by the member, then
execution and success. Repeat the proposal request with the same key to see
the original action ID. The ticket version stays at 2.

This terminal workflow provisions human subjects, memberships and agent keys
directly in the local database. The [browser demo](browser-demo.md) provisions
separate reviewer sessions without operator credentials. Operator provisioning remains available even when registration and
login are disabled.
Use at least 32 random bytes of secret material for HS256,
and keep the signing secret server-side. Agent credentials are 32 random
bytes in unpadded base64url with a `jekro_` prefix. Store the SHA-256 digest of
the full credential. Set `agent_keys.revoked_at` to revoke future API calls,
or remove the agent's grant or deactivate the agent to prevent queued effects
at the worker's authorization check.

## Human ticket writes

Use JSON under `/projects/:projectId`. All four human roles can
`POST /tickets` for a 201 detail response. Only title is required. The other
fields default to empty text, Normal and Open. Admins, Managers and Developers
can `PUT /tickets/:ticketId` with all five editable fields and the version
they read. A successful PUT returns 200 and the current detail. Example PUT body

```json
{
  "title": "Restore access",
  "description": "Safari discards the session after sign-in.",
  "acceptanceCriteria": "Login succeeds.\nRefresh preserves the session.",
  "priority": "high",
  "status": "in_review",
  "expectedVersion": 1
}
```

Text is trimmed. Title requires 1–200 UTF-16 code units, description allows
8,000 and criteria 4,000. Priorities are low, normal, high and urgent.
Statuses are open, in_progress, in_review and done. Unknown keys and invalid
values return 400. Missing credentials return 401. Agent writes and insufficient
access return 403. Within an authorized project, missing and foreign tickets
return 404. A stale version returns 409 even for an otherwise unchanged edit.

The transaction locks membership and the scoped ticket before comparing versions.
A change increments the version once, including a requirements-only edit.
This invalidates strict proposals at approval or execution. Pending append-only
comments retain their existing semantics. As with board moves, human edits use
ticket versions. The agent history records ledger events only.

### Assignment and soft deletion

Signed-in Admins, Managers and Developers can set `assignee` on creation or
PUT, using the object from `assign_ticket`. Omit it to keep the assignment
on edit or send `null` to clear it. The editor uses the first 100 members
and project overview agents. The API accepts any eligible project assignee.
A change to any combination of fields increments the version once. A no-op
preserves it. Submitters and demo users cannot assign.

Admins and Managers use **Delete ticket** on the detail page or send
`DELETE /projects/:projectId/tickets/:ticketId` with JSON
`{"expectedVersion":3}`. A 204 removes the ticket from active views.
Further attempts and ordinary reads return 404. A stale version or any
non-deleted child returns 409, including a Done child that could be reopened.
Handle each child explicitly first. A deletion and a child creation lock the
same parent. Whichever commits first prevents the other operation.

The retained row is immutable. Deletion releases the live assignment so it
cannot block membership removal. Human history reads by ID include a separate
`deletion` record with actor ID, UTC time, final version and prior assignee.
Agent event IDs and cursors stay intact. Action details, comments and execution
records remain available under their original authorization rules. Demo cleanup
retains projects with deletion evidence, which counts against the retention cap.

Pending proposals leave review lists and cannot be approved. Their original
expiry still applies. A reviewer with the action ID may explicitly reject
them. Matching idempotent retries return the original proposal. Workers lock
the target even for comments and children. If deletion won, an otherwise
valid queued action fails with `target_missing` and the job completes in the
same transaction. If execution won, its evidence and any version change stand.
Never roll back to a worker that skips these checks after enabling deletion.

### Rollout and future task input

Run `node apps/api/scripts/migrate.mjs` against the intended DATABASE_URL
before deploying the API, then deploy the web client. Migration 0012 adds
two non-null text columns with empty defaults and length checks. Allow for
an exclusive table lock while PostgreSQL checks existing rows. Existing IDs,
creation times, versions and action references stay intact. On application
rollback retain the columns to preserve new data. A failed migration rolls
back transactionally. Correct the cause and rerun the migration command.

Plain multiline criteria keep ordering and line breaks without separate
checklist identities or completion state. A future runner can snapshot
`{projectId, ticketId, version, title, description, acceptanceCriteria}` from
an authorized read, bind review to that snapshot and recheck the version
before dispatch. Pass text as untrusted JSON data to the SDK. Keep repository
selection, credentials, tools, sandbox limits and approval policy under
independent server control. Ticket content cannot grant capabilities.

## Admin agent management

Use a non-demo Admin JWT and the project prefix above. All writes recheck
membership inside the transaction. Agent and key lists return at most 100
items ordered by ID. Pass the last ID as `?after=` for the next page.

- `POST /agents` takes `{"name":"Triage","allowedActions":["add_comment"]}`.
  `PATCH /agents/:agentId` replaces the supplied name or grants. An empty
  grant list denies all agent access. `GET /agents` includes inactive rows.
- `POST /agents/:agentId/keys` takes `{}`. Save the returned `key` securely
  at issuance. `GET /agents/:agentId/keys` exposes only ID, prefix and
  revocation time. Migration 0014 gives legacy digests an ID and null prefix.
  Rotate by issuing a replacement and revoking the old ID.
- `DELETE /agents/:agentId/keys/:keyId` blocks future use of that credential.
  To stop queued jobs, remove the grant or use `DELETE /agents/:agentId`
  to permanently deactivate the principal and revoke every key. History stays.

The API uses fixed per-minute windows per process, with 1,200 project
requests per socket peer, 300 requests and 60 proposals per agent, 60 demo
proposals per person and 10 key issues per project. A 429 includes
Retry-After. Apply per-client limits at the trusted ingress too. Shared
proxies share the peer budget. Never put credentials in URLs or ticket text.

## Local accounts and project roles

The development launcher enables local accounts. To enable them when starting
the API directly set `JEKRO_ACCOUNTS_ENABLED=true`. The default outside the
launcher is disabled. Enabling this flag opens registration. Use an isolated
development instance. Disabling issuance does not invalidate signed tokens
before their expiry. Sign out clears the current tab. No refresh or password
recovery flow is provided.

- `POST /auth/register` and `POST /auth/login` accept `username` (3–40 ASCII
  letters, digits, underscores or hyphens, stored lowercase) and `password`
  (12–256 characters). Passwords use Node scrypt with a random 16-byte salt,
  N=32768, r=8 and p=3. Both return a one-hour JWT, expiry and user identity.
  They share a 20-attempt per-peer, per-process minute limit.
  `GET /auth/me` restores the authenticated user's ID and name.
- `POST /projects` accepts `{"name":"Platform"}`. The human creator becomes
  Admin in the same transaction. The server enables the fixed M1 policy
  on these projects. `GET /projects` lists the caller's memberships.
  Existing operator-issued human JWTs remain supported.
- `GET /projects/:projectId/members` returns the project's user IDs, roles
  and local usernames. Both lists use the last ID as `?after=` after 100 rows.
  There is no global directory. Admins and Managers can POST a registered
  user's `userId` and `role` to that collection. PATCH a member's ID with
  `role` or DELETE the membership. Only an Admin can grant or change Admin.
  Self-changes and removal with assigned tickets are blocked.
- Admins, Managers and Developers can include `assignee` at ticket creation
  using the same shape as assignment proposals. Demo sessions cannot grant
  memberships, create projects, issue credentials or create assigned tickets.
  The agent-only `GET /projects/:projectId/agent` reports its ID and grants.

## Repeatable triage

Run `npm ci` and `npm run dev` with Node 24 and Docker Compose. In the
local browser choose **Sign in → Create account**. Use a new disposable
username and password. After registration close the Projects dialog.
In a second Bash shell run the following from the repository root.

```bash
read -r -p 'Local username: ' username
read -r -s -p 'Local password: ' password
printf '%s' "$password" | node scripts/triage-demo.mjs "$username"
unset password
```

The helper logs in against the loopback API, creates a fresh project,
provisions a three-grant agent and assigns the Safari ticket. It passes
only the scoped key and assignment to the HTTP runner and revokes that key
in a finally block. Inspect credentials if the helper is interrupted.
Use the printed project name at sign-in. In **Approvals**, check the
reason and Open → Done change. Approve it, open the ticket, and verify
High priority, Done, version 3 and 12 history events. Run the script again
to test rejection on a fresh ticket. Expect Open, High, version 2 and no
closing job. Keep the worker running.

For a previously assigned ticket set `JEKRO_AGENT_KEY` securely and run
`node apps/worker/src/triage-cli.ts PROJECT_ID TICKET_ID ORIGINAL_VERSION`.
The default API is http://127.0.0.1:3000. Set `JEKRO_API_URL` for another
trusted HTTPS or local endpoint. Repeat the same arguments after interruption.
The runner reuses the per-action keys, waits for comment and priority success
and proposes closing against exactly the next version. A later edit requires
fresh review. The script uses fixed example text and performs no real
duplicate detection.
