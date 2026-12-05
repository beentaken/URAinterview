# System architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (React + Vite)"]
    UI["ConfigPanel<br/>pick / edit / save / share"]
    APP["App.tsx<br/>draft state, load + apply"]
    CFG["configure()<br/>configuration.ts (provided)"]
    CLIENT["api.ts<br/>fetch + X-User-Id"]
    MAP["arcgis-map + FeatureLayer<br/>renderer (colour/size)"]
    TBL["arcgis-feature-table<br/>tableTemplate (order/visibility)"]
    UI --> APP
    APP --> CLIENT
    APP --> CFG
    CFG --> MAP
    CFG --> TBL
  end

  subgraph Backend["Backend (Node + Express)"]
    ROUTES["app.ts<br/>REST routes + error mapping"]
    ZOD["schema.ts<br/>zod validation"]
    REPO["db.ts<br/>ConfigRepository"]
    SEED["defaults.ts<br/>default configuration"]
    ROUTES --> ZOD
    ROUTES --> REPO
    SEED -. seeded on start .-> REPO
  end

  DB[("SQLite<br/>configurations table")]
  ARC[("ArcGIS Online<br/>Landscape_Trees FeatureServer")]

  CLIENT -- "HTTP /api/configurations" --> ROUTES
  REPO --> DB
  MAP -- "features" --> ARC
  TBL -- "features" --> ARC
```

## Key flows

**Start-up:** App calls `GET /api/configurations` and `GET /api/configurations/default`, puts the default into `draft`, and once the layer and table exist `configure()` applies it.

**Edit:** The panel edits `draft` (debounced 150 ms) and `configure()` re-applies it. Nothing is sent to the server yet.

**Save:** `POST /api/configurations {name, config}`. The server validates, stores it as `private` and tags the owner from `X-User-Id`.

**Share:** `POST /api/configurations/:id/publish` (owner only) flips visibility to `published`. Other users then see it under "Shared by others". `POST .../unpublish` reverses it.

## Data model

```
configurations(
  id TEXT PK, dataset_id TEXT, name TEXT,
  config_json TEXT,                -- the Configuration schema, validated on write
  owner_id TEXT NULL,              -- NULL = system (the default)
  visibility 'private'|'published',
  is_default INT, created_at, published_at)
```
