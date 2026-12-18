# HFL Frontend

React and Vite application for the HFL Logistics System. This repository contains the frontend application snapshot.

## Local development

Use the Node.js version supported by the locked Vite dependencies. Install from the lockfile with `npm ci`.

Copy `.env.example` to `.env` and set `VITE_API_URL` to a local or approved API endpoint. Keep credentials and production values out of frontend environment files.

- `npm run dev` starts the local Vite server.
- `npm run build` creates the static app in `dist/`.

Production hosting and shared deployment configuration remain in the original HFL monorepo and were not migrated in this split.
