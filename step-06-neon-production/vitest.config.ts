import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { esmExternalRequirePlugin, type ResolvedConfig } from "vite";
import { defineConfig } from "vite-plus";

const bareBuiltins = builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : m));
const nodeBuiltins = new Set(bareBuiltins);
const FACADE_PREFIX = "node-builtin-facade:";
const OPTIONAL_PG_NATIVE_ID = "optional-stub:pg-native";

const workerdPgBuiltinsPlugin = {
	name: "workerd-pg-builtins",
	resolveId(id: string, _importer?: string, options?: { kind?: string }) {
		if (id.startsWith(FACADE_PREFIX) || id === OPTIONAL_PG_NATIVE_ID) {
			return id;
		}
		if (id === "pg-native") {
			return { id: OPTIONAL_PG_NATIVE_ID };
		}
		if (id.startsWith("cloudflare:") || id.startsWith("workerd:")) {
			return { id, external: true };
		}
		const bare = id.startsWith("node:") ? id.slice(5) : id;
		if (!nodeBuiltins.has(bare)) {
			return undefined;
		}
		const prefixed = `node:${bare}`;
		if (options?.kind === "require-call") {
			return { id: `${FACADE_PREFIX}${prefixed}` };
		}
		return { id: prefixed, external: true };
	},
	load(id: string) {
		if (id === OPTIONAL_PG_NATIVE_ID) {
			return {
				code: 'const err = new Error("Cannot find module pg-native"); err.code = "MODULE_NOT_FOUND"; throw err;',
			};
		}
		if (id.startsWith(FACADE_PREFIX)) {
			const prefixed = id.slice(FACADE_PREFIX.length);
			return {
				code: `import * as m from ${JSON.stringify(prefixed)};\nmodule.exports = m.default ?? m;\n`,
			};
		}
		return undefined;
	},
};

function readTestDatabaseUrl(): string | undefined {
	if (process.env.TEST_DATABASE_URL?.trim()) {
		return process.env.TEST_DATABASE_URL.trim();
	}
	const devVarsPath = resolve(process.cwd(), ".dev.vars");
	if (!existsSync(devVarsPath)) {
		return undefined;
	}
	for (const rawLine of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		if (line.startsWith("TEST_DATABASE_URL=")) {
			const val = line
				.slice("TEST_DATABASE_URL=".length)
				.trim()
				.replace(/^["']|["']$/g, "");
			if (val && !val.includes("USER:PASSWORD@HOST")) {
				return val;
			}
		}
	}
	return undefined;
}

const testDatabaseUrl = readTestDatabaseUrl();

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			...(testDatabaseUrl
				? {
						miniflare: {
							bindings: {
								DATABASE_URL: testDatabaseUrl,
							},
						},
					}
				: {}),
		}),
		{
			name: "workerd-pg-optimize-deps",
			configResolved(config: ResolvedConfig) {
				const ssrOpt = config.environments?.ssr?.optimizeDeps;
				if (!ssrOpt) return;
				ssrOpt.exclude = [
					...(ssrOpt.exclude ?? []),
					"cloudflare:sockets",
					"pg-native",
					...bareBuiltins.map((m) => `node:${m}`),
				];
				ssrOpt.rolldownOptions ??= {};
				ssrOpt.rolldownOptions.platform = "neutral";
				const existing = Array.isArray(ssrOpt.rolldownOptions.plugins)
					? ssrOpt.rolldownOptions.plugins
					: ssrOpt.rolldownOptions.plugins
						? [ssrOpt.rolldownOptions.plugins]
						: [];
				ssrOpt.rolldownOptions.plugins = [
					workerdPgBuiltinsPlugin,
					esmExternalRequirePlugin({
						external: [/^node:/, /^cloudflare:/, /^workerd:/],
						skipDuplicateCheck: true,
					}),
					...existing,
				];
			},
		},
	],
	test: {
		testTimeout: 180000,
		hookTimeout: 120000,
		deps: {
			optimizer: {
				ssr: {
					enabled: true,
					include: ["pg"],
				},
			},
		},
	},
});
