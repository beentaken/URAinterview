import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, `/api/*` is proxied to the backend so the browser sees a single origin (no CORS needed).
// For a real deployment serve both behind one reverse proxy, or set VITE_API_URL (see src/api.ts).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": process.env.BACKEND_URL ?? "http://localhost:3001" } },
});
