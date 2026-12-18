import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

function readLocalConnectionString(): string | undefined {
	const preferredKey = process.env.VITEST ? "TEST_DATABASE_URL" : "DATABASE_URL";
	const fallbackKey = process.env.VITEST ? "DATABASE_URL" : "TEST_DATABASE_URL";
	const envValue = (process.env[preferredKey] ?? process.env[fallbackKey] ?? "").trim();
	if (envValue && !envValue.includes("USER:PASSWORD@HOST")) {
		return envValue;
	}

	const devVarsPath = resolve(process.cwd(), ".dev.vars");
	if (!existsSync(devVarsPath)) {
		return undefined;
	}

	const parsed = new Map<string, string>();
	for (const rawLine of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq <= 0) continue;
		const key = line.slice(0, eq).trim();
		const value = line
			.slice(eq + 1)
			.trim()
			.replace(/^["']|["']$/g, "");
		if (value && !value.includes("USER:PASSWORD@HOST")) {
			parsed.set(key, value);
		}
	}

	return parsed.get(preferredKey) ?? parsed.get(fallbackKey);
}

const localConnectionString = readLocalConnectionString();

export default defineConfig({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-17",
		entrypoint,
		env: {
			DB: bindings.d1({
				id: "663b0469-3253-43b5-9d5d-f5f2c0feaaf5",
				name: "learn-mcp-step-06-auth",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "9a5f5edc8cb541f7b0009066ea425763",
				...(localConnectionString ? { dev: { connectionString: localConnectionString } } : {}),
			}),
		},
	},
});
