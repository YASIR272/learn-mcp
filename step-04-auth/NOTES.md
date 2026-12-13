Live MCP URL: https://learn-mcp-step-04.yasir-elitetrading.workers.dev/mcp

# Step 04: Adding Authorization with Better Auth and D1 — Stockroom Notes Server

**Done when:** Only signed-in users with a valid audience-bound OAuth token can access `/mcp`, every user belongs to a company (tenant) with a role (`admin` or `member`), notes in Workers KV (`learn-mcp-step-04-notes`) are isolated per `org:<orgId>:user:<userId>:note:<noteId>`, `list_company_members` enforces admin-only access, all tests pass, and both Claude and ChatGPT sign in and use the live server.

## What Was Built

- **Worker:** `learn-mcp-step-04` (`compatibilityDate: "2026-12-13"` UTC), stateless `createMcpHandler` once at module level + `AsyncLocalStorage` per-request authenticated scope + `requireMcpAuth` (`@better-auth/mcp`).
- **Auth Database (Cloudflare D1):** `learn-mcp-step-04-auth` (`b4aae119-f31d-4331-a497-ea2835879e81`), storing only Better Auth users, sessions, JWKS keys, OAuth clients/tokens/consents, organizations, and memberships (`migrations/0001_better_auth_init.sql`).
- **Better Auth Plugins (`src/auth-config.ts` & `src/auth.ts`, instantiated per request):**
  - `jwt()` — signs EdDSA (`Ed25519`) access tokens and publishes public keys at `/api/auth/jwks`.
  - `organization()` — creates a personal workspace (`admin` role) on a user's first sign-in and stores company memberships.
  - `mcp()` — acts as the OAuth 2.1 authorization server + RFC 9728 protected resource metadata (`/.well-known/oauth-protected-resource/mcp`), binds tokens to `resource` (`.../mcp`), rotates refresh tokens (`refreshTokenReuseInterval: 0`), and embeds `orgId` + `role` via `customAccessTokenClaims`.
  - `cimd()` — accepts Client ID Metadata Documents (`metadataProfile: "mcp-2026-07-28"`) with a Worker-safe fetcher (`src/cimd.ts`), while keeping Dynamic Client Registration (`allowDynamicClientRegistration: true`, `allowUnauthenticatedClientRegistration: true`) as fallback.
- **Per-Request Authorization & Isolation (`src/index.ts`):**
  - Unauthenticated calls to `/mcp` receive `401 Unauthorized` with `WWW-Authenticate` pointing to `/.well-known/oauth-protected-resource/mcp`.
  - Validated tokens resolve `userId` and `orgId` exclusively from the verified JWT (never from tool arguments), and re-check membership and current `role` in D1 `member` on **every request**.
  - Notes KV keys are prefixed `org:<orgId>:user:<userId>:note:<noteId>` across `list_notes`, `get_note`, `create_note`, `delete_note`, and `note://{id}` resources.
  - `list_company_members` (admin-only) checks `role === "admin" || role === "owner"` and returns a clear `403`-style error for `member` callers.

## CIMD vs. Dynamic Client Registration (DCR)

- **Preferred (`cimd()`):** Modern MCP clients such as **Claude** and **ChatGPT** (`https://chatgpt.com/oauth/client.json`) prefer **Client ID Metadata Documents (CIMD)** when `client_id_metadata_document_supported: true` is advertised, using an HTTPS URL as their `client_id`.
- **Fallback (`allowDynamicClientRegistration`):** Kept enabled for older MCP clients/inspectors that register via `POST /api/auth/oauth2/register`.

## Security Review

- **Token Checks:** `requireMcpAuth` validates signature against Better Auth's JWKS, `iss`, `aud` (`resource`), and `exp` on every `/mcp` call, and `src/index.ts` re-queries D1 membership so removed/demoted users lose access immediately.
- **CIMD Fetcher (`src/cimd.ts`):** Enforces HTTPS-only public hosts (blocking localhost, `.local`, `.internal`, and private/link-local IP ranges), uses `redirect: "manual"`, refuses HTTP `301`, `302`, `303`, `307`, and `308` redirects, and passes `304 Not Modified` through for `If-None-Match` cache revalidation.
- **Login & Consent CSP (`src/pages.ts`):** `form-action` explicitly allows `'self' http://127.0.0.1:* http://localhost:* https:` so Chromium browsers can follow OAuth redirects back to client callbacks.
- **Secrets:** `BETTER_AUTH_SECRET` is stored only in Cloudflare Worker secrets (and `.dev.vars` locally, git-ignored); `.dev.vars.example` holds placeholders only.

## How to Run, Test, Set Secrets, and Deploy

```bash
cd step-04-auth
npm install
npm run typecheck  # cf workers types && tsc
npm run check      # cf workers types && vp check
npm test           # Vitest suite in workerd (401/discovery, PKCE token flow, cross-user isolation, 403 role check, CIMD redirects/304)
npm run dev        # local Worker at http://localhost:8787/mcp
```

Before deploying, set the Worker secret directly in your own terminal (never paste secrets in chat):

```bash
npx cf workers secrets update BETTER_AUTH_SECRET
npm run deploy
```

## Client Testing, Screenshots & Milestone 1 Defence

- **Claude (`claude.png`):** Verified OAuth sign-up/sign-in in Claude Desktop against `https://learn-mcp-step-04.yasir-elitetrading.workers.dev/mcp`. Created a high-priority note (`note_mx15ohcm_1514c7`) and ran `list_company_members`, returning Yasir (`admin`) in personal workspace `org_74d43ed3c1754b26`.
- **ChatGPT (`chatgpt.png`, `chatgpt-2.png`):** Verified OAuth sign-in in ChatGPT (`chatgpt.com` custom connector with OAuth authentication) using the same account; ChatGPT listed the exact note (`note_mx15ohcm_1514c7`) and admin company membership from D1 + Workers KV.
- **Milestone 1 Defence Video (<= 5 min):** https://www.loom.com/share/b8ec3b3efeca49baa2ed4a1b5e126b35

## Reflection

Learned: How OAuth 2.1 with Better Auth (`mcp()`, `cimd()`, `jwt()`, `organization()`) and Cloudflare D1 lock down an MCP server so every request carries a verified user ID, company ID, and live DB-checked role, keeping each user's KV notes isolated.
Hard: Understanding why Cloudflare Workers requires `redirect: "manual"` in the CIMD fetcher (because `redirect: "error"` throws in `fetch`), why `application_type: "native"` is required for loopback DCR redirects, and why CSRF origin checks require an `Origin` header on cookie-authenticated consent requests.
Next on my own: Set `BETTER_AUTH_SECRET` in Cloudflare, deploy `learn-mcp-step-04`, test sign-in in Claude and ChatGPT, record the Milestone 1 defence video, tag `step-04-done`, and move to Step 05 (Neon Postgres relational schema).
