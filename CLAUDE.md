# Claude Development Guide

Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for project structure, build rules, renderer
policy, TypeScript conventions, testing, and deployment. Keep shared architecture facts there.

## Claude-specific notes

- Before finishing, run `npm run typecheck && npm run lint && npm test`.
- Run `npm run build` when changing Vite config, HTML, assets, or shaders.
- Keep files under 1000 lines; split modules by responsibility.
- Do not add `as any`, `@ts-ignore`, or `@ts-expect-error`; the type-safety ratchet enforces this.
- Do not commit generated local state such as `build/`, `.idea/`, `.playwright-mcp/`, or `*.pid`.
