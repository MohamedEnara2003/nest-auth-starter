# Authentication Flows

The diagrams below are simplified from the services in `src/modules/iam/auth/services/`. The full narrative is in [08-authentication-and-authorization.md](../08-authentication-and-authorization.md).

## Signup with email OTP

```mermaid
sequenceDiagram
    participant C as Client
    participant A as AuthController
    participant S as SignupService
    participant O as OtpService (Redis + Lua)
    participant M as MailProducer (BullMQ)
    participant DB as PostgreSQL
    C->>A: POST /auth/signup/start (email, captcha)
    A->>S: signupStart
    S->>O: request OTP (rate-limit + cooldown Lua)
    O->>M: enqueue OTP mail
    A-->>C: 202 Accepted (response is the same whether or not the account exists)
    C->>A: POST /auth/signup/verify (email, code)
    A->>S: signupVerify -> verify OTP (Lua)
    S-->>C: 200 + __Host-signup_token cookie (15 min)
    C->>A: POST /auth/signup/complete (name, password)
    A->>S: signupComplete -> claim signup token (Lua)
    S->>DB: runInTransaction: insert user + credential + session
    S-->>C: 201 access token + refresh cookie
```

## Login with optional TOTP challenge

```mermaid
sequenceDiagram
    participant C as Client
    participant L as LoginService
    participant LA as LoginAttemptService (Redis)
    participant CH as LoginChallengeService (Redis)
    participant T as TotpService
    participant I as AuthSessionIssuer
    C->>L: POST /auth/login (email, password, captcha)
    L->>LA: check lock / record failure (Lua, exponential lock)
    alt bad credentials
        L-->>C: 401 (generic error, dummy Argon2 verify keeps timing uniform)
    else 2FA disabled
        L->>I: createSessionWithin + finalize
        I-->>C: 200 access token + refresh cookie
    else 2FA enabled
        L->>CH: create challenge
        L-->>C: 200 challengeId
        C->>L: POST /auth/login/verify (challengeId, TOTP) or /auth/login/recovery
        L->>CH: claim (single-use)
        L->>T: verify TOTP or recovery code (lockout Lua)
        L->>I: issue session, then consume challenge
        I-->>C: 200 access token + refresh cookie
    end
```

## Access-token validation (every non-public route)

```mermaid
sequenceDiagram
    participant C as Client
    participant G as AccessTokenGuard
    participant J as CustomJwtService
    participant R as AuthStateService (Redis)
    C->>G: Authorization: Bearer token
    G->>J: verifyAccessToken (RS256 pinned, iss/aud, kid lookup)
    G->>R: getSnapshot(sid)
    alt revoked or activeJti differs from token jti
        G-->>C: 401 AUTH_TOKEN_INVALID
    else Redis unavailable
        G-->>C: 503 SERVICE_UNAVAILABLE (fail closed)
    else valid
        G->>G: request.user = {userId, sessionId, role}
    end
```

## Refresh rotation and logout

```mermaid
sequenceDiagram
    participant C as Client
    participant RS as RefreshService
    participant DB as user_sessions
    participant R as Redis auth state
    C->>RS: POST /auth/refresh (refresh cookie + Origin)
    RS->>DB: look up session by refresh_token_locator, verify HMAC hash
    alt presented token equals previous hash
        alt within REUSE_GRACE_SECONDS of rotated_at
            RS-->>C: re-issue (concurrent-tab tolerance)
        else outside grace
            RS->>DB: revoke session (reuse_detected)
            RS->>R: markRevoked(sid)
            RS-->>C: 401 AUTH_REFRESH_REUSED + audit refresh_token_reused
        end
    else current token
        RS->>DB: rotate hash, keep previous hash
        RS->>R: setActiveJtiUnlessRevoked(sid, new jti)
        RS-->>C: 200 new access token + new refresh cookie
    end
    C->>RS: POST /auth/logout (Bearer)
    RS->>DB: revoke session (logout)
    RS->>R: markRevoked(sid)
    RS-->>C: 204 + clear cookie
```

## Google OAuth (OIDC with PKCE)

```mermaid
sequenceDiagram
    participant C as Browser
    participant A as AuthController
    participant OS as OAuthStateService (Redis)
    participant G as Google
    participant OA as OAuthAuthService
    C->>A: GET /auth/oauth/google/authorize
    A->>OS: store state + PKCE verifier, set oauth_tx cookie
    A-->>C: 302 to Google
    C->>G: consent
    G-->>C: 302 /auth/oauth/google/callback?code&state
    C->>A: callback
    A->>OA: callback: validate state, exchange code, verify id_token
    OA->>OA: login, provision, or link the account
    OA-->>C: 302 to frontend + short-lived oauth_handoff cookie
    C->>A: POST /auth/oauth/exchange
    A-->>C: 200 access token + refresh cookie
```
