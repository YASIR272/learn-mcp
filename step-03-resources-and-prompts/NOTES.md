Live MCP URL: https://learn-mcp-step-03.yasir-elitetrading.workers.dev/mcp

# Step 03: Resources and Prompts — Stockroom Notes Server

**Done when:** Every Stockroom note in Workers KV (`learn-mcp-step-03-notes`) is exposed as a `note://{id}` MCP resource (`resources/list`, `resources/read`, and `resourcesChanged` notifications), the `summarize_notes` prompt works with or without a `tag`, all Vitest/check/typecheck checks pass, and the live `/mcp` server is verified in Claude, ChatGPT, and/or MCP Inspector.

## What Was Built

- **Worker:** `learn-mcp-step-03` (`compatibilityDate: "2026-12-11"` UTC), stateless `createMcpHandler` (`agents/mcp/server`) + `@modelcontextprotocol/server` v2.4.0.
- **Own KV Binding:** `NOTES` bound to `learn-mcp-step-03-notes` (`bfa6cd2ac23f4709b481a8145d826b89`), isolated from Step 02 (`learn-mcp-step-02-notes`).
- **Tools (kept from Step 02):** `list_notes`, `get_note`, `create_note`, and `delete_note` with Zod 4 `z.object(...)` schemas, `structuredContent`, safety annotations (`readOnlyHint`, `destructiveHint`), recoverable errors, and `untrusted_user_note` boundary warnings.
- **Resources (`note://{id}`):** Registered `account-note` via `ResourceTemplate("note://{id}", { list, complete })`. `resources/list` returns saved note summaries, `resources/read` returns formatted note text (or throws `ResourceNotFoundError` for missing IDs), and `complete.id` autocompletes existing note IDs.
- **List-Changed Notifications:** `create_note` and `delete_note` call `mcpHandler.notify.resourcesChanged()` so clients receive `notifications/resources/list_changed`.
- **Prompt (`summarize_notes`):** Registered with an optional `tag` argument (`SummarizeNotesArgsSchema`) returning a user message instructing the model to gather notes via `list_notes`, `get_note`, or attached `note://{id}` resources while treating note bodies as untrusted user data.

## Why `resourcesChanged()` Notifications Only Reach the Same Handler (and How to Watch Locally)

- `createMcpHandler` uses an in-memory event bus (`InMemoryServerEventBus`) inside a single Cloudflare Worker isolate. When `mcpHandler.notify.resourcesChanged()` runs, it can only push `notifications/resources/list_changed` to SSE streams (`subscriptions/listen`) currently held open on that **same handler instance in the same isolate**.
- In local `workerd` (`vitest` / `cf dev`), `workerd` also forbids synchronous cross-request I/O on another request's `ReadableStream`, so `onerror` intentionally ignores `"Cannot perform I/O on behalf of a different request"` when a second local request triggers a notification while another local request owns the SSE stream.
- **Why this is fine for Step 03:** Clients refresh `resources/list` when opening or reconnecting to a server, and production multi-isolate pub/sub belongs in Durable Objects (Step 11 / Step 15) rather than in-memory state.

### Watching Notifications Locally with Two `curl` Commands

Start the local server (`npm run dev`, default `http://localhost:8787/mcp`), then open two terminals:

1. **Terminal 1 — Hold an open `subscriptions/listen` SSE stream:**

```powershell
curl.exe -N -X POST http://localhost:8787/mcp ^
  -H "Content-Type: application/json" ^
  -H "Accept: application/json, text/event-stream" ^
  -H "MCP-Protocol-Version: 2026-07-28" ^
  -H "MCP-Method: subscriptions/listen" ^
  -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"subscriptions/listen\",\"params\":{\"notifications\":{\"resourcesListChanged\":true},\"_meta\":{\"io.modelcontextprotocol/protocolVersion\":\"2026-07-28\",\"io.modelcontextprotocol/clientCapabilities\":{},\"io.modelcontextprotocol/clientInfo\":{\"name\":\"curl-listener\",\"version\":\"1.0.0\"}}}}"
```

2. **Terminal 2 — Create a note while the stream is open:**

```powershell
curl.exe -X POST http://localhost:8787/mcp ^
  -H "Content-Type: application/json" ^
  -H "Accept: application/json, text/event-stream" ^
  -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"create_note\",\"arguments\":{\"title\":\"Karachi Foods pricing\",\"body\":\"Ali asked for Friday bulk rates.\",\"tags\":[\"pricing\",\"karachi\"],\"priority\":\"high\"}}}"
```

## Why MCP Prompts Are Rarely Used Today vs. Skills Over MCP (Step 10)

| Dimension                    | MCP Prompts (Step 03)                                                                                                          | Skills Over MCP (Step 10)                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Who picks it**             | **User-controlled:** the human selects it from a slash menu or prompt picker.                                                  | **Model-controlled (with user intent):** the model discovers available skills and loads the right one for the task.                            |
| **When it loads**            | Only when a user manually starts or triggers the prompt at the start of a turn.                                                | **On demand (progressive disclosure):** loaded mid-conversation whenever the workflow needs it.                                                |
| **Cross-client portability** | Weak—many web/mobile clients (including parts of ChatGPT and custom connectors) hide or inconsistently surface prompt pickers. | Strong—built on standard `skill://` resources (`resources/read`) plus tool instructions that work reliably across Claude, ChatGPT, and agents. |

## Tool, Resource, or Prompt? (Whole-Server Review)

| Feature                        | Primitive             | Who Controls It | Why It Fits (and Should It Move?)                                                                                                                                                                                                                   |
| ------------------------------ | --------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_note`                  | **Tool**              | Model           | Mutates Workers KV (`readOnlyHint: false`) with model-supplied `title`, `body`, `tags`, and `priority`. Must stay a tool.                                                                                                                           |
| `delete_note`                  | **Tool**              | Model           | Irreversible deletion (`destructiveHint: true`) requiring a model-supplied ID and host confirmation. Must stay a tool.                                                                                                                              |
| `list_notes`                   | **Tool**              | Model           | Dynamic search/filter/pagination (`limit`, `cursor`, `tag`, `priority`, `sort`) chosen at runtime by the model. Must stay a tool.                                                                                                                   |
| `get_note`                     | **Tool**              | Model           | Model-controlled lookup by ID (`readOnlyHint: true`). **Keep alongside `note://{id}`** so clients that do not surface resource attachments in chat can still read full notes.                                                                       |
| `account-note` (`note://{id}`) | **Resource Template** | Host App / User | Read-only data at a stable URI (`note://{id}`) that a rep can intentionally attach to a chat without triggering a tool call. Keep as a resource.                                                                                                    |
| `summarize_notes`              | **Prompt**            | User            | Canned manager review workflow with optional `tag`. Keep for Step 03 to demonstrate `prompts/list` + `prompts/get`, then **graduate to a Skill over MCP in Step 10** so the model can invoke the review procedure automatically across all clients. |

## How to Run, Test, and Deploy

```bash
cd step-03-resources-and-prompts
npm install
npm run typecheck  # cf workers types && tsc
npm run check      # cf workers types && vp check (format + lint + types)
npm test           # Vitest suite in workerd (@cloudflare/vitest-plugin)
npm run dev        # local Worker at http://localhost:8787/mcp
npm run deploy     # deploys learn-mcp-step-03 to Cloudflare Workers
```

## How to Test in Clients & MCP Inspector

1. **Seed 1–2 notes first** (using MCP Inspector or `curl`), so `resources/list` is non-empty when you open the attach menu.
2. **claude.ai / Claude Desktop:** Remove the Step 02 connector (Free plan allows 1 custom connector), add `https://learn-mcp-step-03.yasir-elitetrading.workers.dev/mcp`, attach a `note://{id}` resource from the `+` / connector menu, and run the `summarize_notes` prompt from the `/` or connector prompt picker. Save screenshot as `claude.png`.
3. **ChatGPT (`chatgpt.com/plugins`):** Add `https://learn-mcp-step-03.yasir-elitetrading.workers.dev/mcp` (No authentication). Record in this file whether ChatGPT surfaces resources/prompts directly in the UI or falls back to the tools (`list_notes` / `get_note`), and save screenshot as `chatgpt.png` (plus MCP Inspector screenshot if ChatGPT hides resources/prompts).
4. **MCP Inspector (if a client hides resources or prompts):**
   ```bash
   npx @modelcontextprotocol/inspector
   ```
   Connect using **Streamable HTTP** to `https://learn-mcp-step-03.yasir-elitetrading.workers.dev/mcp`, test **Resources → List Resources / Read Resource**, **Resources Templates → `note://{id}`**, and **Prompts → `summarize_notes`**.

## Client Testing & Screenshots

- **Claude (`claude.png`, `claude-2.png`):** Verified in Claude Desktop against `https://learn-mcp-step-03.yasir-elitetrading.workers.dev/mcp`. `claude.png` shows saving a high-priority Karachi Foods note (`note_mxjltp7f_027421`) and invoking the `/summarize_notes` prompt; `claude-2.png` shows attaching `note_mxjltp7f_027421` (`note://{id}` resource) directly in chat and summarizing it.
- **ChatGPT (`chatgpt.png`):** Verified in ChatGPT (`chatgpt.com` custom connector with No authentication). ChatGPT currently invokes the server's tools (`list_notes` / `get_note`) cleanly to list and summarize high-priority notes, while it does not surface MCP resource attach (`+`) or `/` prompt pickers in the same way Claude does—which is why keeping `list_notes` and `get_note` alongside `note://{id}` and `summarize_notes` keeps the server portable across clients.
- **MCP Inspector (`inspector.png`, `inspector-2.png`):** Verified against `https://learn-mcp-step-03.yasir-elitetrading.workers.dev/mcp` over Streamable HTTP. `inspector.png` shows the **Resources** tab (`URIs (1)`, `Templates (1)` for `Stockroom Account Note`, and `resources/read` returning `note://note_mxjltp7f_027421`); `inspector-2.png` shows the **Prompts** tab (`summarize_notes` returning the user message template).

## Reflection

Learned: How the three MCP primitives split control (model picks tools, app/user attaches `note://{id}` resources, user picks `summarize_notes` prompts), why `resourcesChanged()` on a stateless `createMcpHandler` only reaches open `subscriptions/listen` streams in the same isolate, and why reusable procedures graduate to Skills over MCP in Step 10 for cross-client portability.
Hard: Local `workerd` forbids cross-request `ReadableStream` writes on `subscriptions/listen` SSE streams and cold-start Vitest runs can hit the default runner timeout; resolved by closing the SSE stream before mutating in the integration test, filtering the expected cross-request error in `onerror`, and increasing Vitest `testTimeout`/`hookTimeout` to `120000` ms.
Next on my own: Review, commit, tag `step-03-done`, and push in GitHub Desktop, update the hackathon submission form if needed, and move directly into Step 04 (`Adding Authorization with Better Auth and D1`) to add OAuth sign-in, companies, and per-user note scoping.
