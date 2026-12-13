import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-13",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "61945954ac2541d8a30c73069d6c3eff" }),
			DB: bindings.d1({
				id: "b4aae119-f31d-4331-a497-ea2835879e81",
				name: "learn-mcp-step-04-auth",
			}),
		},
	},
});
