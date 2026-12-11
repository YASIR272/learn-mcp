# Good vs. Bad MCP Tool Design Comparison (Step 02)

This note compares the deliberately badly designed [`do_note`](./src/bad-tool-example.ts) tool against our production Stockroom notes toolset (`list_notes`, `get_note`, `create_note`, `delete_note`) in [`src/index.ts`](./src/index.ts).

## Side-by-Side Comparison

| Dimension                | Bad Design (`do_note`)                                                                                   | Good Design (`list_notes`, `get_note`, `create_note`, `delete_note`)                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool Name**            | `do_note` gives no hint whether it reads, writes, or deletes, and misses search keywords users say.      | Clear verb-noun names (`list_notes`, `get_note`, `create_note`, `delete_note`) match user intent and on-demand tool search.                   |
| **Description**          | Omitted completely — the model has to guess what `"save"` or `"del"` means.                              | Clear descriptions state what the tool does, when to use it, and how IDs come from `list_notes`.                                              |
| **Input Schema (Zod 4)** | Optional loose strings (`action`, `id`, `data`) allow missing fields or invalid actions like `"remove"`. | Required fields, string length bounds (`.min(1).max(120)`), enums (`PrioritySchema`, `SortOrderSchema`), and `.describe(...)` guardrails.     |
| **Annotations**          | None — a host cannot tell read operations from permanent deletes.                                        | `readOnlyHint: true` on `list_notes`/`get_note`; `destructiveHint: true` on `delete_note` so hosts can ask for confirmation.                  |
| **Output Shape**         | Returns `"ok"` plain text only; downstream UI or caller has to guess IDs.                                | Returns both a readable summary and schema-checked `structuredContent` (including `nextCursor` pagination and `untrusted_user_note` framing). |
| **Errors**               | Throws raw `ERR_BAD_ACTION` exception with no recovery path.                                             | Returns `isError: true` with a clear message telling the model what went wrong and what to call next (`list_notes`).                          |
| **State Lifetime**       | Stores notes in a module-level `Map`, which disappears across Cloudflare Worker isolates.                | Stores notes in Cloudflare Workers KV (`NOTES`) with lightweight metadata for fast paginated `list_notes`.                                    |

## Why the Good Version Gets Called Correctly More Often

Models never read our TypeScript implementation; they see only the tool's **name**, **description**, **JSON Schema**, and **annotations**. Splitting one vague action-bag into focused tools gives each operation its own tight schema and accurate safety annotations, eliminates guessed parameter strings, keeps context small via cursor pagination, and turns invalid-ID mistakes into recoverable next steps.
