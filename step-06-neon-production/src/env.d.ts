/// <reference types="vite/client" />

declare namespace Cloudflare {
	interface Env {
		HYPERDRIVE?: Hyperdrive;
		BETTER_AUTH_SECRET?: string;
		BETTER_AUTH_URL?: string;
		DATABASE_URL?: string;
		TEST_DATABASE_URL?: string;
	}
}
