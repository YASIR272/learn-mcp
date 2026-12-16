import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-14",
		entrypoint,
		env: {
			DB: bindings.d1({
				id: "f7cf22d3-2fdf-4e44-976c-cf61a0822714",
				name: "learn-mcp-step-05-auth",
			}),
		},
	},
});
