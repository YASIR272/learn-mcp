Live MCP URL: https://learn-mcp-step-01.yasir-elitetrading.workers.dev/mcp

# Step 01: Hello World — Remote MCP Server on Cloudflare

A minimal stateless remote MCP server (`learn-mcp-step-01`) built on Cloudflare Workers with `createMcpHandler` (`agents/mcp/server`), MCP SDK v2 (`@modelcontextprotocol/server@2.4.0`), TypeScript 7 (`noEmit`), Vite+, and Zod 4. It exposes two tools over Streamable HTTP at `/mcp`:

- `greet`: returns a friendly Stockroom welcome message for a required non-empty `name`.
- `get_time`: returns the current date and time in an optional IANA `timezone` (default `UTC`), or a clear `isError` message on an invalid timezone.

## Why `McpServer` Is Created Inside the Factory

`createMcpHandler` is instantiated once at module level, while `createServer()` builds a fresh `McpServer` instance on every HTTP request. If a single `McpServer` were created at module level and shared across requests, concurrent callers in the same Worker isolate would share transport and server state, causing cross-request interference or transport errors.

## How to Run, Test, and Deploy

```bash
cd step-01-hello-world
npm install
npm run typecheck    # cf workers types && tsc
npm run check        # cf workers types && vp check
npm test             # runs 4 Vitest tests in workerd, including 20 concurrent greet calls
npm run dev          # local Worker via cf dev (test /mcp with MCP Inspector)
npm run deploy       # builds with Vite and deploys to Cloudflare Workers via cf deploy
```

## Cloudflare CLI (`cf`) Commands Used

- `npx cf workers types`: generates `.cloudflare/types/index.d.ts` from `cloudflare.config.ts`.
- `npx cf auth login` / `npx cf auth whoami`: signs in to Cloudflare in the browser and verifies the active account.
- `npx cf build` / `npx cf deploy --prebuilt --dry-run`: bundles with Cloudflare's Vite plugin and verifies the upload before publishing.
- `npx cf deploy`: deploys `learn-mcp-step-01` to `https://learn-mcp-step-01.yasir-elitetrading.workers.dev`.

## Client Testing

- **Claude Desktop:** Connected `https://learn-mcp-step-01.yasir-elitetrading.workers.dev/mcp` as a custom connector; verified `greet` and `get_time` (`claude.png`).
- **ChatGPT:** Connected as a custom MCP server with **No authentication**; verified `greet` and `get_time` (`chatgpt.png`).

## Reflection

Learned: How a stateless remote MCP server works on Cloudflare Workers over Streamable HTTP `/mcp`, why a fresh `McpServer` per request prevents concurrent request mixing, and how both Claude and ChatGPT connect to the same deployed URL.
Hard: ChatGPT failed with "Couldn't discover OAuth settings" by default and `cf deploy` needed a registered `workers.dev` subdomain; resolved by switching ChatGPT's authentication setting to "No authentication" and confirming `yasir-elitetrading.workers.dev` in Cloudflare Dashboard.
Next on my own: Review, commit, tag `step-01-done`, and push in GitHub Desktop, submit the form, and check Step 02 (`Designing Good Tools`) to improve tool design and Workers KV notes.
