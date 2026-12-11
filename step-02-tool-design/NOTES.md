Live MCP URL: https://learn-mcp-step-02.yasir-elitetrading.workers.dev/mcp

# Step 02: Designing Good Tools — Stockroom Notes Server

Refactored `learn-mcp-step-01` into `learn-mcp-step-02`, replacing the demo tools with a Stockroom account-notes toolset backed by Cloudflare Workers KV (`NOTES` namespace `learn-mcp-step-02-notes`, ID `6123fd30f95a4a2cadbde37fc2c26015`).

## Tools Implemented

- `list_notes`: returns paged note summaries (using KV `cursor` pagination, optional `tag` / `priority` / `sort` enum filters) without loading full bodies into model context (`readOnlyHint: true`, `destructiveHint: false`).
- `get_note`: reads one full note by `id` (`readOnlyHint: true`), returning a clear recoverable error (`isError: true` guiding the model to `list_notes`) if the ID does not exist.
- `create_note`: validates `title`, `body`, `tags`, and `priority` (`low | normal | high`) with Zod 4, writes to Workers KV (`note:<id>` with lightweight metadata for listing), and returns structured content plus text (`readOnlyHint: false`, `destructiveHint: false`).
- `delete_note`: deletes an existing note by `id` (`destructiveHint: true`, `readOnlyHint: false`), returning a clear recoverable error if the ID is missing.

## Why Workers KV Instead of Memory, and How Clients Use Hints

- **Stateless Workers:** Cloudflare can run multiple Worker isolates across regions, so any note saved in a module-level `Map` would vanish on the next call or isolate recycle. Storing notes in Workers KV keeps them durable across all Worker copies.
- **Tool Annotations & Prompt Injection:** Claude and ChatGPT inspect `readOnlyHint` and `destructiveHint` to distinguish safe reads from permanent deletes that need user confirmation, and returned note text is explicitly labeled as untrusted user data (`untrusted_user_note`).
- **Bad vs. Good Comparison:** [`src/bad-tool-example.ts`](./src/bad-tool-example.ts) and [`TOOL-DESIGN-COMPARISON.md`](./TOOL-DESIGN-COMPARISON.md) compare a vague `do_note` design against the four focused tools.

## How to Run, Test, and Deploy

```bash
cd step-02-tool-design
npm install
npm run check      # cf workers types && vp check
npm run typecheck  # cf workers types && tsc
npm test           # runs 4 Vitest tests in workerd (tools/list annotations, KV pagination, missing-ID errors)
npm run deploy     # deploys learn-mcp-step-02 with NOTES KV binding
```

## Client Testing

Tested all five realistic prompts (create high-priority Karachi Foods note, list summary, get full note, check missing ID `note-missing-999`, delete note) without naming tools in both clients:

- **Claude Desktop:** `claude.png`, `claude-2.png`, `claude-3.png`
- **ChatGPT:** `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png`

## Reflection

Learned: How tool names, opening descriptions, tight Zod 4 schemas, cursor pagination, `structuredContent`, safety annotations (`readOnlyHint`, `destructiveHint`), and recoverable errors guide models to choose the right tool without guessing, and why Workers KV must replace in-memory state.
Hard: Zoomed-out screenshots became unreadable, and `robocopy` partial copies caused `workerd.exe` `write EPIPE` and a `zod` hash mismatch locally; solved by taking multi-part 100%-zoom screenshots and verifying binary/hash integrity before running `vp check`, `vitest`, and `cf deploy`.
Next on my own: Review, commit, tag `step-02-done`, and push in GitHub Desktop, then move to Step 03 (`Resources and Prompts`) to expose notes as MCP Resources (`note://{id}`) and add a reusable prompt.
