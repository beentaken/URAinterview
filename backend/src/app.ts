import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import type { ConfigRepository } from "./db";
import { DIVISION_OF_ZONE, USER_ID_PATTERN, ZONES, createConfigurationSchema, createGroupSchema, setZoneSchema, shareTargetSchema, zoneSchema } from "./schema";

/**
 * Identity: there is no login in this exercise. The client generates a random id once and
 * sends it as `X-User-Id`. It's enough to model "my configs" vs "everyone's", but it is NOT
 * authentication (anyone can claim any id).
 * EXTENSION: replace `viewerId()` with a JWT/OIDC session lookup; nothing else changes
 * because handlers only ever see the resulting id.
 */
function viewerId(req: Request): string | null {
  const h = req.header("x-user-id");
  return h && USER_ID_PATTERN.test(h) ? h : null;
}
function requireViewer(req: Request, res: Response): string | null {
  const id = viewerId(req);
  if (!id) res.status(401).json({ error: "missing_or_invalid_user_id", message: "Send a valid X-User-Id header." });
  return id;
}

export function createApp(repo: ConfigRepository) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

  // List: default + published by anyone + my own. (Dataset is implicit for now; see README.)
  app.get("/api/configurations", (req, res) => {
    res.json({ items: repo.listVisible(viewerId(req)) });
  });

  // The configuration the app loads on first start.
  app.get("/api/configurations/default", (req, res) => {
    res.json(repo.getVisible("default", viewerId(req)));
  });

  app.get("/api/configurations/:id", (req, res) => {
    const found = repo.getVisible(req.params.id, viewerId(req));
    if (!found) return void res.status(404).json({ error: "not_found" });
    res.json(found);
  });

  // Create a custom configuration (always starts private).
  app.post("/api/configurations", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const { name, config } = createConfigurationSchema.parse(req.body);
    res.status(201).json(repo.create(owner, name, config));
  });

  // Sharing = publishing: published configs appear in everyone's list.
  // EXTENSION: add `POST /:id/shares` for per-user/group sharing, or a revocable share token.
  const visibilityHandler = (visibility: "published" | "private") => (req: Request, res: Response) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const result = repo.setVisibility(req.params.id, owner, visibility);
    if (result === "not_found") return void res.status(404).json({ error: "not_found" });
    if (result === "forbidden") return void res.status(403).json({ error: "forbidden", message: "Only the owner can change this." });
    res.json(repo.getVisible(req.params.id, owner));
  };
  app.post("/api/configurations/:id/publish", visibilityHandler("published"));
  app.post("/api/configurations/:id/unpublish", visibilityHandler("private"));

  // ---- Sharing with specific people or groups (owner only) ----
  const fail = (res: Response, code: "not_found" | "forbidden") =>
    code === "not_found"
      ? res.status(404).json({ error: "not_found" })
      : res.status(403).json({ error: "forbidden", message: "Only the owner can change this." });

  // Who is this config shared with?
  app.get("/api/configurations/:id/shares", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const r = repo.listShares(req.params.id, owner);
    if (typeof r === "string") return void fail(res, r);
    res.json(r);
  });

  // Share with ONE person ({ userId }) or ONE group ({ groupId }).
  app.post("/api/configurations/:id/shares", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const target = shareTargetSchema.parse(req.body);
    const r =
      "userId" in target ? repo.shareWithUser(req.params.id, owner, target.userId)
      : "zone" in target ? repo.shareWithZone(req.params.id, owner, target.zone)
      : repo.shareWithGroup(req.params.id, owner, target.groupId);
    if (r !== "ok") return void fail(res, r);
    res.status(201).json(repo.listShares(req.params.id, owner));
  });

  app.delete("/api/configurations/:id/shares/users/:userId", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const r = repo.unshareWithUser(req.params.id, owner, req.params.userId);
    if (r !== "ok") return void fail(res, r);
    res.json(repo.listShares(req.params.id, owner));
  });

  app.delete("/api/configurations/:id/shares/zones/:zone", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const zone = zoneSchema.parse(req.params.zone);
    const r = repo.unshareWithZone(req.params.id, owner, zone);
    if (r !== "ok") return void fail(res, r);
    res.json(repo.listShares(req.params.id, owner));
  });

  app.delete("/api/configurations/:id/shares/groups/:groupId", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const r = repo.unshareWithGroup(req.params.id, owner, req.params.groupId);
    if (r !== "ok") return void fail(res, r);
    res.json(repo.listShares(req.params.id, owner));
  });

  // ---- Divisions: the four SCDF divisions act as built-in groups ----
  // Zone -> division: South=1st, East=2nd, North=3rd, West=4th.
  app.get("/api/zones", (_req, res) => {
    res.json({ items: ZONES.map((zone) => ({ zone, division: DIVISION_OF_ZONE[zone] })) });
  });

  // Which division am I in? (null until I choose one)
  app.get("/api/me/zone", (req, res) => {
    const me = requireViewer(req, res);
    if (!me) return;
    res.json({ zone: repo.getUserZone(me) });
  });

  // Join a division. Anything shared with that division becomes visible to me right away.
  app.put("/api/me/zone", (req, res) => {
    const me = requireViewer(req, res);
    if (!me) return;
    const { zone } = setZoneSchema.parse(req.body);
    repo.setUserZone(me, zone);
    res.json({ zone });
  });

  // ---- Groups: a named list of user ids you can share with in one go ----
  app.get("/api/groups", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    res.json({ items: repo.listGroups(owner) });
  });

  app.post("/api/groups", (req, res) => {
    const owner = requireViewer(req, res);
    if (!owner) return;
    const { name, memberIds } = createGroupSchema.parse(req.body);
    res.status(201).json(repo.createGroup(owner, name, memberIds));
  });

  app.use((_req, res) => res.status(404).json({ error: "not_found" }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      return void res.status(400).json({
        error: "validation_failed",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    if (err instanceof SyntaxError) return void res.status(400).json({ error: "invalid_json" });
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  });

  return app;
}
