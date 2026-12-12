import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-11",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "bfa6cd2ac23f4709b481a8145d826b89" }),
		},
	},
});
