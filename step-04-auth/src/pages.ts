import type { UserOrganizationSummary } from "./auth.ts";

const PAGE_CSP =
	"default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:* http://localhost:* https:;";

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function htmlResponse(body: string, status = 200): Response {
	return new Response(body, {
		status,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy": PAGE_CSP,
			"Cache-Control": "no-store",
		},
	});
}

export function renderLoginPage(): Response {
	return htmlResponse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Stockroom MCP — Sign In</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f6f7fb; color: #111827; margin: 0; padding: 24px; display: grid; place-items: center; min-height: 100vh; }
    .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 28px; width: 100%; max-width: 400px; box-shadow: 0 8px 24px rgba(17,24,39,.06); }
    h1 { margin: 0 0 6px; font-size: 20px; }
    p.sub { margin: 0 0 20px; color: #4b5563; font-size: 14px; }
    .tabs { display: flex; gap: 8px; margin-bottom: 16px; }
    .tabs button { flex: 1; padding: 8px 12px; border: 1px solid #d1d5db; background: #f9fafb; border-radius: 8px; cursor: pointer; font-weight: 600; }
    .tabs button.active { background: #111827; color: #fff; border-color: #111827; }
    label { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 4px; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px; }
    button.primary { width: 100%; margin-top: 18px; padding: 11px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-size: 15px; font-weight: 600; cursor: pointer; }
    button.primary:disabled { opacity: .6; cursor: wait; }
    .error { margin-top: 12px; color: #b91c1c; font-size: 13px; min-height: 18px; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Stockroom Notes MCP</h1>
    <p class="sub">Sign in or create an account to connect your AI assistant.</p>
    <div class="tabs">
      <button type="button" id="tab-signin" class="active">Sign In</button>
      <button type="button" id="tab-signup">Create Account</button>
    </div>
    <form id="auth-form">
      <div id="name-wrap" style="display:none;">
        <label for="name">Full Name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Yasir Ali" />
      </div>
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters" />
      <button class="primary" type="submit" id="submit-btn">Sign In</button>
      <div class="error" id="error-box"></div>
    </form>
  </main>
  <script>
    let mode = "signin";
    const tabIn = document.getElementById("tab-signin");
    const tabUp = document.getElementById("tab-signup");
    const nameWrap = document.getElementById("name-wrap");
    const nameInput = document.getElementById("name");
    const submitBtn = document.getElementById("submit-btn");
    const errBox = document.getElementById("error-box");

    function setMode(next) {
      mode = next;
      tabIn.classList.toggle("active", next === "signin");
      tabUp.classList.toggle("active", next === "signup");
      nameWrap.style.display = next === "signup" ? "block" : "none";
      nameInput.required = next === "signup";
      submitBtn.textContent = next === "signin" ? "Sign In" : "Create Account & Continue";
      errBox.textContent = "";
    }
    tabIn.addEventListener("click", () => setMode("signin"));
    tabUp.addEventListener("click", () => setMode("signup"));

    document.getElementById("auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      errBox.textContent = "";
      submitBtn.disabled = true;
      try {
        const email = document.getElementById("email").value.trim();
        const password = document.getElementById("password").value;
        const oauthQuery = window.location.search.slice(1);
        const endpoint = mode === "signin" ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email";
        const payload = mode === "signin"
          ? { email, password, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }
          : { name: nameInput.value.trim() || email.split("@")[0], email, password, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) };

        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errBox.textContent = data.message || data.error_description || data.error || "Authentication failed.";
          return;
        }
        if (data && data.url) {
          window.location.assign(data.url);
          return;
        }
        if (oauthQuery) {
          window.location.assign("/api/auth/oauth2/authorize?" + oauthQuery);
          return;
        }
        window.location.assign("/");
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : "Network error.";
      } finally {
        submitBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`);
}

export function renderConsentPage(params: {
	userEmail: string;
	clientName: string;
	scopes: string[];
	organizations: UserOrganizationSummary[];
	activeOrganizationId: string;
}): Response {
	const orgOptions = params.organizations
		.map((org) => {
			const selected = org.id === params.activeOrganizationId ? " selected" : "";
			return `<option value="${escapeHtml(org.id)}"${selected}>${escapeHtml(org.name)} (${escapeHtml(org.role)})</option>`;
		})
		.join("");

	const scopeItems = params.scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join("");

	return htmlResponse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Access — Stockroom MCP</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f6f7fb; color: #111827; margin: 0; padding: 24px; display: grid; place-items: center; min-height: 100vh; }
    .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 28px; width: 100%; max-width: 440px; box-shadow: 0 8px 24px rgba(17,24,39,.06); }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 14px; color: #374151; font-size: 14px; line-height: 1.5; }
    label { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 4px; }
    select { width: 100%; padding: 10px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px; background: #fff; }
    ul { margin: 8px 0 18px; padding-left: 20px; font-size: 13px; color: #374151; }
    .actions { display: flex; gap: 10px; margin-top: 16px; }
    button { flex: 1; padding: 11px; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer; }
    button.allow { border: 0; background: #2563eb; color: #fff; }
    button.deny { border: 1px solid #d1d5db; background: #fff; color: #111827; }
    .error { margin-top: 12px; color: #b91c1c; font-size: 13px; min-height: 18px; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Authorize ${escapeHtml(params.clientName)}</h1>
    <p>Signed in as <strong>${escapeHtml(params.userEmail)}</strong>. Choose which company workspace to connect:</p>
    <label for="org-select">Company</label>
    <select id="org-select">${orgOptions}</select>
    <p style="margin-top:14px;margin-bottom:4px;"><strong>Requested permissions:</strong></p>
    <ul>${scopeItems || "<li><code>mcp</code></li>"}</ul>
    <div class="actions">
      <button type="button" class="deny" id="deny-btn">Deny</button>
      <button type="button" class="allow" id="allow-btn">Allow</button>
    </div>
    <div class="error" id="error-box"></div>
  </main>
  <script>
    const errBox = document.getElementById("error-box");
    const allowBtn = document.getElementById("allow-btn");
    const denyBtn = document.getElementById("deny-btn");
    const orgSelect = document.getElementById("org-select");
    const initialOrg = ${JSON.stringify(params.activeOrganizationId)};

    async function submitConsent(accept) {
      errBox.textContent = "";
      allowBtn.disabled = true;
      denyBtn.disabled = true;
      try {
        const chosenOrg = orgSelect.value;
        if (accept && chosenOrg && chosenOrg !== initialOrg) {
          const orgRes = await fetch("/api/auth/organization/set-active", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ organizationId: chosenOrg }),
          });
          if (!orgRes.ok) {
            throw new Error("Could not select that company.");
          }
        }
        const oauthQuery = window.location.search.slice(1);
        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ accept, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || data.error_description || data.error || "Consent request failed.");
        }
        if (data && data.url) {
          window.location.assign(data.url);
          return;
        }
        window.location.assign("/");
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : "Error processing consent.";
      } finally {
        allowBtn.disabled = false;
        denyBtn.disabled = false;
      }
    }
    allowBtn.addEventListener("click", () => submitConsent(true));
    denyBtn.addEventListener("click", () => submitConsent(false));
  </script>
</body>
</html>`);
}
