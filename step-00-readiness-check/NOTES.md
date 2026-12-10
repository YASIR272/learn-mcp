# Step 00: Readiness Check Notes

## Tool Versions

| Tool | Version | Status |
| --- | --- | --- |
| `node --version` | `v24.24.0` | Passed (>= `24.22.1`) |
| `npm --version` | `11.21.3` | Passed |
| `git --version` | `git version 2.53.0.windows.1` | Passed |
| `npx cf --version` | `1.1.0` | Passed |

- **What `cf` is for in this bootcamp:** `cf` is the Cloudflare CLI (replacing Wrangler) used by our coding agent to generate Worker types (`cf workers types`), manage secrets (`cf workers secrets update`), and deploy our remote MCP servers to Cloudflare Workers.

## Seven Readiness Checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | Forked `panaversity/learn-mcp` to `YASIR272/learn-mcp`, synced with `upstream`, cloned locally to `E:\MCP HACKATHAN`, and set up GitHub Desktop for human-in-the-loop review, commit, tag (`step-00-done`), and push. |
| 2. The terminal | Yes | Verified `node v24.24.0`, `npm 11.21.3`, `git 2.53.0`, and `npx cf 1.1.0`; tested `$env:STOCKROOM_ENV = "dev"` in PowerShell and verified that a new terminal window prints nothing because environment variables set inside one shell live only in that session. |
| 3. Reading TypeScript | Yes | Reviewed `checkStock`: Zod `.int()` rejects `2.5` before any HTTP request (`{ ok: false, message: "sku and a positive whole quantity are required" }`), `await` waits for `fetch`'s Promise, and a `404` response returns `{ ok: false, message: "Stock service answered 404" }`. |
| 4. HTTP, JSON and APIs | Yes | Ran `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp`: observed `HTTP/1.1 200 OK`, `Content-Type: application/json; charset=utf-8`, and `"default_branch": "main"`; confirmed a missing repo returns `404 Not Found` and `Authorization: Bearer` carries an access token. |
| 5. SQL basics | Yes | Traced `customers` + `orders` `JOIN`: `WHERE o.total > 100` removes order 12 (`50`), leaving one row `Karachi Foods | 500` (`300 + 200`); `orders.customer_id` is a foreign key referencing primary key `customers.id`. |
| 6. Keeping secrets safe | Yes | Checked `.gitignore` (`.dev.vars`, `.dev.vars.*`, `.env`, `hyperdrive.json` ignored); local Workers read `NEON_URL` from `.dev.vars`, production uses `cf workers secrets update NEON_URL`, and any leaked key in a public repo must be rotated/revoked first. |
| 7. Working with Claude in a Claude project | Yes | Verified `CLAUDE.md` / `AGENTS.md` workspace rules (never commit or push automatically, propose plans and require approval) and inspected `.claude/skills/` (`build-mcp-server`, `build-mcp-app`, `build-mcpb`); using Claude Free + ChatGPT Free for live client testing. |

## Reflection

Learned: How GitHub forks vs local clones work, why Node `24.22.1+` and `cf` are needed, how TypeScript/Zod validation, HTTP JSON responses, SQL `JOIN`/`WHERE`/`GROUP BY`, and `.dev.vars` secret safety fit together before building MCP servers.
Hard: Updating Node.js past `24.22.1` on Windows when `nvm` lacked admin permission in `C:\Program Files\nvm`; solved it by installing official Node `v24.24.0` in `E:\tools\node-v24.24.0` and updating User `PATH`.
Next on my own: Review `step-00-readiness-check/NOTES.md` in GitHub Desktop, commit (`step-00: readiness check`), tag `step-00-done`, push to `YASIR272/learn-mcp`, and start Step 01 (`Hello World`).
