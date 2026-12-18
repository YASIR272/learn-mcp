import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_BYTES = 16 * 1024;

function isPrivateOrReservedIp(hostname: string): boolean {
	const bare = hostname.replace(/^\[|\]$/g, "").toLowerCase();

	if (
		bare === "localhost" ||
		bare.endsWith(".localhost") ||
		bare.endsWith(".local") ||
		bare.endsWith(".internal")
	) {
		return true;
	}

	// IPv4 literal check
	const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
	if (ipv4Match) {
		const octets = ipv4Match.slice(1).map(Number);
		const [a, b] = octets;
		if (octets.some((o) => o > 255)) return true;
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
		return false;
	}

	// IPv6 loopback, unspecified, link-local, unique-local, or IPv4-mapped
	if (
		bare === "::" ||
		bare === "::1" ||
		bare.startsWith("fe80:") ||
		bare.startsWith("fc") ||
		bare.startsWith("fd") ||
		bare.startsWith("::ffff:")
	) {
		return true;
	}

	return false;
}

export function validatePublicHttpsUrl(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error("CIMD metadata URL must be a valid absolute URL.");
	}
	if (parsed.protocol !== "https:") {
		throw new Error("CIMD metadata URL must use HTTPS.");
	}
	if (parsed.username || parsed.password) {
		throw new Error("CIMD metadata URL must not contain credentials.");
	}
	if (parsed.hash) {
		throw new Error("CIMD metadata URL must not contain a fragment.");
	}
	if (isPrivateOrReservedIp(parsed.hostname)) {
		throw new Error(
			"CIMD metadata URL must target a public host, not a private or loopback address.",
		);
	}
	return parsed;
}

export type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Worker-safe Client ID Metadata Document fetcher:
 * - enforces HTTPS and blocks private/loopback hosts
 * - uses `redirect: "manual"` (Workers throws on `redirect: "error"`)
 * - explicitly refuses HTTP 301/302/303/307/308 redirects
 * - allows HTTP 304 Not Modified through for `If-None-Match` cache revalidation
 */
export function createCimdFetcher(
	fetchImpl: FetchFn = fetch,
	options?: { timeoutMs?: number; maxBytes?: number },
): ClientMetadataResourceFetch {
	const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;

	return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const rawUrl =
			typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		const validated = validatePublicHttpsUrl(rawUrl);

		const timeoutSignal = AbortSignal.timeout(timeoutMs);
		const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;

		const response = await fetchImpl(validated.toString(), {
			...init,
			redirect: "manual",
			signal,
		});

		if (response.redirected || REDIRECT_STATUSES.has(response.status)) {
			await response.body?.cancel().catch(() => {});
			throw new Error(`CIMD metadata fetch refused redirect (HTTP ${response.status}).`);
		}

		// Preserve 304 Not Modified so @better-auth/cimd can revalidate via If-None-Match.
		if (response.status === 304) {
			return response;
		}

		const contentLengthHeader = response.headers.get("content-length");
		if (contentLengthHeader) {
			const declaredLength = Number.parseInt(contentLengthHeader, 10);
			if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
				await response.body?.cancel().catch(() => {});
				throw new Error(`CIMD metadata document exceeded ${maxBytes} byte limit.`);
			}
		}

		return response;
	};
}
