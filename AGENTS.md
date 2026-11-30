# Repository Agent Guide

Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) before changing this repository. It is the
single source of truth for architecture, build commands, conventions, testing, and deployment.
Update it when shared project facts change; keep agent-specific instructions in each agent file.

## Core checks

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run build` for frontend, asset, or shader changes

Use `.js` suffixes for local TypeScript imports. Keep changes surgical, avoid type escape hatches,
and do not commit generated local state or build artifacts.
