# Configurable Trees: saved map & table configurations

Full-stack extension of the starter app. Users can apply a standard configuration, tweak it, save it under a name through a backend API, reopen it later, and share it with other users.

```
frontend/   React + Vite + ArcGIS Maps SDK (the starter app, extended)
backend/    Node + Express + SQLite REST API
docs/       Architecture diagram (Mermaid)
```

## Solution overview

| Requirement | How it is met |
|---|---|
| 1. Symbology | Configuration controls colour and/or size by a numeric field via stops. Editable in the panel; applied with the provided `configure()`. |
| 2. Attribute display | `tableConfig.columns` is the ordered list of shown columns; absent fields are hidden. The panel has show/hide checkboxes and up/down buttons. |
| 3. Default config | Seeded into the database on backend start-up (`backend/src/defaults.ts`) and loaded on first app start via `GET /api/configurations/default`. |
| 4. Custom configs | "Save" posts the current settings and a name; they appear under "My configurations" and persist in SQLite. |
| 5. Sharing | Three levels, all owner-controlled and revocable: **everyone** (publish), **one person** (by user id), a **division** (the four SCDF divisions are built-in groups: South/East/North/West) or a custom **group** (named list of user ids). Anything shared with you appears under "Shared by others". |

## Architecture

See [`docs/architecture.md`](docs/architecture.md) for the diagram and flows.

- **Frontend** keeps one piece of state, the `draft` configuration. Selecting a saved config copies it into `draft`; edits mutate `draft`; an effect applies it to the layer and table. The server is only involved on load, save and share.
- **Backend** is three small layers: routes (`app.ts`), validation (`schema.ts`, zod) and persistence (`db.ts`, a repository holding all SQL). A route never touches SQL, and the repository never touches HTTP.
- **Identity**: no login. The browser generates a random id once and sends it as `X-User-Id`. The backend uses it only to decide ownership and what is visible.
- **Visibility rules** are enforced in the repository: private configs are visible to the owner only, and a non-owner gets `404` for them (not `403`) so ids cannot be probed.

### Changes to the starter app
- Moved the starter into `frontend/` and added `backend/`.
- `App.tsx`: removed the hard-coded `CONFIG`. It now loads from the API, holds the draft, and applies it from a debounced `useEffect`. The original applied it inside an inline `ref` callback, which re-ran on every render.
- `configuration.ts` (schema + `configure()`) is **unchanged**.
- Added `ConfigPanel.tsx`, `api.ts`, `validate.ts`; `vite.config.ts` proxies `/api` to the backend.

## Run with Docker

```sh
docker compose up --build
```

Open http://localhost:8080. nginx serves the built frontend and proxies `/api` to the backend container; saved configurations persist in the `db-data` volume (`docker compose down -v` wipes them). The first build is slow (the ArcGIS bundle takes a minute or two and about 4 GB of memory).

## Local setup (without Docker)

Requires **Node >= 22.5** (the backend uses the built-in `node:sqlite`, so there is no native compile step).

```sh
# terminal 1: API on :3001 (creates backend/data/app.db on first run)
cd backend
npm install
npm run dev          # npm test runs the API tests; npm run typecheck

# terminal 2: app on :5173
cd frontend
pnpm install         # or: npx pnpm install
pnpm run dev
```

Open http://localhost:5173. Environment variables: `PORT` and `DB_PATH` (backend), `BACKEND_URL` (Vite dev proxy) and `VITE_API_URL` (frontend, if the API is on another origin; the backend enables CORS).

To try sharing, open the app in a second browser profile (each browser has its own anonymous user id).

## API

Base path `/api`. Writes need an `X-User-Id` header (8-64 chars of `[A-Za-z0-9-]`); reads work without it but then only return published configs.

| Method & path | Description |
|---|---|
| `GET /health` | Liveness check. |
| `GET /configurations` | `{ items: [...] }`: default first, then published and the caller's own. |
| `GET /configurations/default` | The default configuration. |
| `GET /configurations/:id` | One config, if visible to the caller (else `404`). |
| `POST /configurations` | Body `{ name, config }`. Creates a **private** config, returns `201`. |
| `POST /configurations/:id/publish` | Owner only. Makes it visible to everyone. |
| `POST /configurations/:id/unpublish` | Owner only. Makes it private again. |
| `GET /configurations/:id/shares` | Owner only. `{ users: [...ids], groups: [...] }` the config is shared with. |
| `POST /configurations/:id/shares` | Owner only. Body `{ userId }` (one person) **or** `{ groupId }` (one group), never both. Idempotent. |
| `DELETE /configurations/:id/shares/users/:userId` | Owner only. Revoke one person. |
| `DELETE /configurations/:id/shares/groups/:groupId` | Owner only. Revoke a whole group. |
| `GET /zones` | The four divisions: South = 1st, East = 2nd, North = 3rd, West = 4th SCDF Division. |
| `GET /me/zone`, `PUT /me/zone` | Read / set which division you belong to. Body `{ zone }`. |
| `POST /configurations/:id/shares` with `{ zone }` | Owner only. Share with everyone in that division (also people who join later). |
| `DELETE /configurations/:id/shares/zones/:zone` | Owner only. Stop sharing with a division. |
| `GET /groups` | Groups you created. |
| `POST /groups` | Body `{ name, memberIds: [userId, ...] }`. Create a group to share with in one go. |

Config object: `{ id, datasetId, name, config, visibility, isDefault, ownedByMe, createdAt, publishedAt }`, where `config` is the `Configuration` type from `frontend/src/configuration.ts`.

Errors: `400 {error:"validation_failed", issues:[{path,message}]}`, `401` (missing/invalid user id), `403` (non-owner touching a published config), `404`.

Validation: name 1-80 chars; colours `#rrggbb`; 2-10 stops with strictly ascending values; sizes 1-100; 1+ unique columns.

## Assumptions and trade-offs

- **Division groups are self-declared.** Each user picks their SCDF division (South = 1st, East = 2nd, North = 3rd, West = 4th) in the panel. With no login, nothing stops someone choosing a division they don't belong to; real auth would assign it. Mapping per SCDF's organisation pages.

- **Single dataset.** The brief has one dataset, so `dataset_id` exists in the schema but the API does not take it yet.
- **Anonymous identity over real auth.** The brief does not ask for login. The trade-off is that anyone can impersonate any id; fine for a demo, not for production.
- **Sharing model.** Visibility is public-or-private, plus extra grants to individual users (`shares` table) and groups (`groups`, `group_members`, `group_shares`). A viewer can see a config if it is published, they own it, it is shared with them, or shared with a group they belong to (one SQL predicate, `ConfigRepository.VISIBLE`). Revoking hides it but does not recall copies people already saved. Groups are plain lists of user ids owned by their creator: there is no invite/accept step, and since identity is anonymous you need the other person's id (shown in the panel as "Your ID").
- **Config stored as a JSON column.** The server never queries inside it and the schema will evolve; validation happens on write. A relational layout would need a migration per new option.
- **SQLite via `node:sqlite`.** Zero setup. It is still marked experimental in Node 22, which prints a warning. The repository class isolates SQL so moving to Postgres is contained.
- **Save always creates a new config** (update/delete were explicitly optional), so edits to a saved config become a new one.
- **Validation is duplicated** in the frontend (`validate.ts`) and backend (`schema.ts`); the backend is authoritative.

## Known limitations

- The Vite production build needs extra memory because of the ArcGIS SDK: `NODE_OPTIONS=--max-old-space-size=4096 pnpm build`.
- The backend does not check that field names exist in the dataset; a config naming an unknown field is accepted and would simply not render.
- No pagination, rate limiting or abuse protection on publishing.
- The editor supports a single colour field and single size field; stops can be edited but not added or removed in the UI (the API accepts 2-10).
- No automated frontend tests. I could not load the live ArcGIS service in my build environment, so the map/table rendering was verified by typecheck and build only (see AI disclosure).

## Further improvements

- Real authentication (OIDC/JWT) in place of `X-User-Id`; group editing and member roles, or revocable share links.
- Update/delete, version history, and "duplicate and edit" for shared configs.
- Validate field names against the FeatureServer metadata; multi-dataset support with `/datasets/:id/configurations`.
- Shared types package (or OpenAPI-generated client) to remove the duplicated schema.
- Admin-managed predefined configurations; categorical (unique-value) symbology.
- Frontend component tests and a Playwright end-to-end test; Postgres + migrations; Dockerfile and CI.

## AI usage disclosure

> **Fill this in before submitting, in your own words.** It must reflect what *you* did. The brief asks for exactly these five points, and a draft is below to edit.

- **Tools used:** Claude (Anthropic), used as a coding assistant.
- **Used for:** drafting the backend (routes, validation, repository, tests), the React panel and this documentation.
- **Accepted suggestion:** *(e.g. storing the configuration as a validated JSON column rather than normalised tables.)*
- **Rejected / changed suggestion:** *(describe one thing you changed, e.g. a design you did not keep.)*
- **Verification:** backend: 16 automated API tests (visibility, ownership, validation, per-user and group sharing); frontend: strict TypeScript check and production build. *(Add what you checked by hand in the browser, e.g. that colour/size/column order change on the map and table.)*
