import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Intentionally badly designed tool kept ONLY for the Step 02 comparison
 * in TOOL-DESIGN-COMPARISON.md (never registered on the live server).
 *
 * Anti-patterns demonstrated:
 * 1. Vague name (`do_note`) instead of clear action verbs (`create_note`, `delete_note`).
 * 2. Missing tool description and missing parameter descriptions.
 * 3. Loose, untyped input schema (free-text `action` + unconstrained `payload`).
 * 4. Module-level `Map` keeps state in Worker memory instead of Workers KV.
 * 5. No `outputSchema`, no `structuredContent`, no `annotations`, and throws raw errors.
 */
const memoryNotes = new Map<string, string>();

const BadNoteInputSchema = z.object({
	action: z.string().optional(),
	id: z.string().optional(),
	data: z.string().optional(),
});

export function registerBadToolExample(server: McpServer): void {
	server.registerTool(
		"do_note",
		{
			inputSchema: BadNoteInputSchema,
		},
		async ({ action, id, data }) => {
			if (action === "save" && id && data) {
				memoryNotes.set(id, data);
				return { content: [{ type: "text", text: "ok" }] };
			}
			if (action === "del" && id) {
				memoryNotes.delete(id);
				return { content: [{ type: "text", text: "ok" }] };
			}
			throw new Error("ERR_BAD_ACTION");
		},
	);
}
