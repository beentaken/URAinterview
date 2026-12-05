import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import type { ConfigRepository } from "./db";
import { createConfigurationSchema } from "./schema";

/**
 * Identity: there is no login in this exercise. The client generates a random id once and
 * sends it as `X-User-Id`. It's enough to model "my configs" vs "everyone's", but it is NOT
 * authentication (anyone can claim any id).
 * EXTENSION: replace `viewerId()` with a JWT/OIDC session lookup; nothing else changes
 * because handlers only ever see the resulting id.
 */
const USER_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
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
