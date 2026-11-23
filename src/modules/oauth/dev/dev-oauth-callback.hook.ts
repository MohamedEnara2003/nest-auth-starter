import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { API_PREFIX } from '@common/constants/api.constants.js';

function renderDevCallbackHtml(nonce: string, mode: 'login' | 'link'): string {
  const title =
    mode === 'link'
      ? 'OAuth Link Callback (Dev)'
      : 'OAuth Login Callback (Dev)';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style nonce="${nonce}">
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 740px; margin: 2rem auto; padding: 0 1rem; color: #111827; background: #f9fafb; }
    .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 1.5rem; box-shadow: 0 1px 2px rgba(0,0,0,0.05); margin-bottom: 1rem; }
    h1 { margin-top: 0; font-size: 1.25rem; }
    h2 { margin-top: 0; font-size: 1.05rem; }
    .status { font-weight: 600; margin-bottom: 1rem; }
    .ok { color: #047857; }
    .err { color: #b91c1c; }
    .hint { color: #4b5563; font-size: 0.9rem; margin-bottom: 1rem; }
    pre { background: #111827; color: #f3f4f6; padding: 1rem; border-radius: 8px; overflow-x: auto; font-size: 0.85rem; }
    .actions { margin-top: 1rem; display: flex; gap: 0.75rem; flex-wrap: wrap; }
    button, a.btn { background: #2563eb; color: #fff; border: none; border-radius: 6px; padding: 0.5rem 0.9rem; font-size: 0.9rem; cursor: pointer; text-decoration: none; }
    button.secondary { background: #4b5563; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    form { display: grid; gap: 0.75rem; }
    label { display: grid; gap: 0.25rem; font-size: 0.85rem; font-weight: 600; }
    input { padding: 0.5rem 0.65rem; border: 1px solid #d1d5db; border-radius: 6px; font-size: 0.9rem; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <div id="status" class="status">Processing OAuth callback...</div>
    <pre id="output">{}</pre>
    <div class="actions">
      <button id="meBtn" type="button" disabled>GET /${API_PREFIX}/users/me</button>
      <button id="oauthBtn" type="button" class="secondary" disabled>GET /${API_PREFIX}/users/me/oauth</button>
      <a class="btn" href="/${API_PREFIX}/auth/oauth/google/authorize">Sign in with Google</a>
    </div>
  </div>

  <div id="linkCard" class="card hidden">
    <h2>Sign in with Password &amp; Link Google</h2>
    <p class="hint">
      An account with this email already exists. Per Option A (no auto-linking), sign in with your password
      (and 6-digit TOTP code if 2FA is enabled) to authorize linking your Google account.
    </p>
    <form id="linkForm">
      <label>
        Email
        <input id="linkEmail" type="email" required autocomplete="email" placeholder="you@example.com" />
      </label>
      <label>
        Password
        <input id="linkPassword" type="password" required autocomplete="current-password" />
      </label>
      <label>
        TOTP Code (optional — only if 2FA is enabled)
        <input id="linkTotp" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="123456" />
      </label>
      <div class="actions">
        <button id="linkSubmit" type="submit">Sign in &amp; Link Google</button>
      </div>
    </form>
  </div>

  <div id="totpCard" class="card hidden">
    <h2>Complete TOTP 2FA Challenge</h2>
    <p class="hint">Enter the 6-digit code from your authenticator app to finish Google sign-in.</p>
    <form id="totpForm">
      <label>
        6-digit TOTP Code
        <input id="totpCode" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required placeholder="123456" />
      </label>
      <div class="actions">
        <button type="submit">Verify &amp; Finish Login</button>
      </div>
    </form>
  </div>

  <script nonce="${nonce}">
    (async () => {
      const statusEl = document.getElementById('status');
      const outputEl = document.getElementById('output');
      const meBtn = document.getElementById('meBtn');
      const oauthBtn = document.getElementById('oauthBtn');
      const linkCard = document.getElementById('linkCard');
      const linkForm = document.getElementById('linkForm');
      const totpCard = document.getElementById('totpCard');
      const totpForm = document.getElementById('totpForm');

      let activeAccessToken = null;
      let activeChallengeId = null;

      function enableAuthButtons(token) {
        activeAccessToken = token;
        meBtn.disabled = false;
        oauthBtn.disabled = false;
      }

      meBtn.addEventListener('click', async () => {
        if (!activeAccessToken) return;
        const res = await fetch('/${API_PREFIX}/users/me', {
          credentials: 'include',
          headers: { Authorization: 'Bearer ' + activeAccessToken },
        });
        outputEl.textContent = JSON.stringify({ endpoint: 'GET /${API_PREFIX}/users/me', httpStatus: res.status, body: await res.json() }, null, 2);
      });

      oauthBtn.addEventListener('click', async () => {
        if (!activeAccessToken) return;
        const res = await fetch('/${API_PREFIX}/users/me/oauth', {
          credentials: 'include',
          headers: { Authorization: 'Bearer ' + activeAccessToken },
        });
        outputEl.textContent = JSON.stringify({ endpoint: 'GET /${API_PREFIX}/users/me/oauth', httpStatus: res.status, body: await res.json() }, null, 2);
      });

      totpForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!activeChallengeId) return;
        const code = document.getElementById('totpCode').value.trim();
        const res = await fetch('/${API_PREFIX}/auth/login/verify', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challengeId: activeChallengeId, code }),
        });
        const body = await res.json();
        outputEl.textContent = JSON.stringify({ endpoint: 'POST /${API_PREFIX}/auth/login/verify', httpStatus: res.status, body }, null, 2);
        if (res.ok && body?.data?.accessToken) {
          statusEl.textContent = 'Google OAuth + TOTP 2FA sign-in succeeded!';
          statusEl.className = 'status ok';
          totpCard.classList.add('hidden');
          enableAuthButtons(body.data.accessToken);
        } else {
          statusEl.textContent = 'TOTP verification failed (HTTP ' + res.status + ').';
          statusEl.className = 'status err';
        }
      });

      linkForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const email = document.getElementById('linkEmail').value.trim();
        const password = document.getElementById('linkPassword').value;
        const totpCode = document.getElementById('linkTotp').value.trim();

        statusEl.textContent = 'Signing in with password...';
        statusEl.className = 'status';
        try {
          const loginRes = await fetch('/${API_PREFIX}/auth/login', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
          });
          let loginBody = await loginRes.json();
          if (!loginRes.ok) {
            statusEl.textContent = 'Password sign-in failed (HTTP ' + loginRes.status + ').';
            statusEl.className = 'status err';
            outputEl.textContent = JSON.stringify({ step: 'login', httpStatus: loginRes.status, body: loginBody }, null, 2);
            return;
          }

          let token = loginBody?.data?.accessToken;
          if (loginBody?.data?.requiresVerification) {
            if (!totpCode) {
              statusEl.textContent = '2FA is enabled on this account — enter your 6-digit TOTP code and submit again.';
              statusEl.className = 'status err';
              outputEl.textContent = JSON.stringify({ step: 'login', body: loginBody }, null, 2);
              return;
            }
            const verifyRes = await fetch('/${API_PREFIX}/auth/login/verify', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ challengeId: loginBody.data.challengeId, code: totpCode }),
            });
            const verifyBody = await verifyRes.json();
            if (!verifyRes.ok) {
              statusEl.textContent = 'TOTP login verification failed (HTTP ' + verifyRes.status + ').';
              statusEl.className = 'status err';
              outputEl.textContent = JSON.stringify({ step: 'login/verify', httpStatus: verifyRes.status, body: verifyBody }, null, 2);
              return;
            }
            token = verifyBody?.data?.accessToken;
          }

          statusEl.textContent = 'Starting authenticated Google link flow...';
          const linkPayload = totpCode ? { password, code: totpCode } : { password };
          const linkRes = await fetch('/${API_PREFIX}/users/me/oauth/google/link/start', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify(linkPayload),
          });
          const linkBody = await linkRes.json();
          outputEl.textContent = JSON.stringify({ step: 'link/start', httpStatus: linkRes.status, body: linkBody }, null, 2);

          if (!linkRes.ok || !linkBody?.data?.authorizationUrl) {
            statusEl.textContent = 'Link initiation failed (HTTP ' + linkRes.status + ').';
            statusEl.className = 'status err';
            return;
          }

          statusEl.textContent = 'Redirecting to Google to complete account linking...';
          statusEl.className = 'status ok';
          window.location.assign(linkBody.data.authorizationUrl);
        } catch (err) {
          statusEl.textContent = 'Network error while linking account.';
          statusEl.className = 'status err';
          outputEl.textContent = JSON.stringify({ error: String(err) }, null, 2);
        }
      });

      const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
      const params = new URLSearchParams(hash);
      if (window.location.hash) {
        history.replaceState(null, '', window.location.pathname);
      }

      const error = params.get('error');
      const status = params.get('status');
      const code = params.get('code');

      if (error) {
        statusEl.textContent = 'OAuth callback returned an error: ' + error;
        statusEl.className = 'status err';
        outputEl.textContent = JSON.stringify({ error }, null, 2);
        if (error === 'account_link_required') {
          linkCard.classList.remove('hidden');
        }
        return;
      }

      if (status) {
        statusEl.textContent = status === 'linked'
          ? 'Google account linked successfully! You can now sign in with Google.'
          : 'OAuth status: ' + status;
        statusEl.className = 'status ok';
        outputEl.textContent = JSON.stringify({ status }, null, 2);
        return;
      }

      if (!code) {
        statusEl.textContent = 'No #code, #status, or #error fragment present.';
        statusEl.className = 'status err';
        outputEl.textContent = JSON.stringify({ hint: 'Start at /${API_PREFIX}/auth/oauth/google/authorize' }, null, 2);
        linkCard.classList.remove('hidden');
        return;
      }

      statusEl.textContent = 'Exchanging single-use handoff code via POST /${API_PREFIX}/auth/oauth/exchange...';
      try {
        const res = await fetch('/${API_PREFIX}/auth/oauth/exchange', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const body = await res.json();
        outputEl.textContent = JSON.stringify({ httpStatus: res.status, body }, null, 2);

        if (res.ok) {
          if (body?.data?.requiresVerification && body?.data?.challengeId) {
            activeChallengeId = body.data.challengeId;
            statusEl.textContent = 'TOTP 2FA verification required — enter your 6-digit code below.';
            statusEl.className = 'status ok';
            totpCard.classList.remove('hidden');
          } else if (body?.data?.accessToken) {
            statusEl.textContent = 'Google OAuth exchange succeeded!';
            statusEl.className = 'status ok';
            enableAuthButtons(body.data.accessToken);
          }
        } else {
          statusEl.textContent = 'OAuth exchange failed (HTTP ' + res.status + ').';
          statusEl.className = 'status err';
        }
      } catch (err) {
        statusEl.textContent = 'Network error while calling exchange endpoint.';
        statusEl.className = 'status err';
        outputEl.textContent = JSON.stringify({ error: String(err) }, null, 2);
      }
    })();
  </script>
</body>
</html>`;
}

function sendDevCallbackPage(
  reply: FastifyReply,
  mode: 'login' | 'link',
): FastifyReply {
  const nonce = randomBytes(16).toString('base64');
  return reply
    .code(200)
    .header('Cache-Control', 'no-store')
    .header('Referrer-Policy', 'no-referrer')
    .header(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'`,
    )
    .type('text/html; charset=utf-8')
    .send(renderDevCallbackHtml(nonce, mode));
}

/**
 * Registers local browser callback test pages in development mode only so
 * developers can exercise the full Google OAuth `#code` fragment handoff,
 * `POST /{API_PREFIX}/auth/oauth/exchange`, TOTP 2FA challenge, and
 * authenticated account linking without running a separate SPA.
 * Never registered in `production` or `test`.
 */
export function installDevOAuthCallbackRoutes(
  fastify: FastifyInstance,
  nodeEnv: string,
): void {
  if (nodeEnv !== 'development') return;

  fastify.get('/auth/oauth/callback', (_req, reply) =>
    sendDevCallbackPage(reply, 'login'),
  );
  fastify.get('/settings/security', (_req, reply) =>
    sendDevCallbackPage(reply, 'link'),
  );
}
