import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-11",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "6123fd30f95a4a2cadbde37fc2c26015" }),
		},
	},
});
