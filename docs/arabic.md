# التوثيق الهندسي الشامل للمشروع باللغة العربية (`nest-auth-starter`)

يمثّل مشروع **`nest-auth-starter`** نواة خلفية (`Backend`) جاهزة للإنتاج لإدارة الهوية والوصول (**IAM — Identity & Access Management**)، مبنية باستخدام **NestJS 12** فوق محرك **Fastify v5** عالي الأداء، مع تصميم أمني صارم يجمع بين سرعة التوكنات الموقعة لا تماثلياً (`RS256 JWT`) والقدرة اللحظية على إبطال الجلسات وكشف سرقة التوكنات عبر **PostgreSQL** و **Redis**.

---

## فهرس المحتويات

1. [نظرة عامة على المشروع وهيكليته المعمارية](#1-نظرة-عامة-على-المشروع-وهيكليته-المعمارية)
2. [أولاً: دورة حياة الـ Access Token والـ Refresh Token بالتفصيل](#2-أولاً-دورة-حياة-الـ-access-token-والـ-refresh-token-بالتفصيل)
   - [لماذا التصميم الهجين (Hybrid Stateless + Stateful)؟](#21-لماذا-التصميم-الهجين-hybrid-stateless--stateful)
   - [مقارنة شاملة بين الـ Access Token والـ Refresh Token](#22-مقارنة-شاملة-بين-الـ-access-token-والـ-refresh-token)
   - [المخطط التسلسلي الكامل لدورة حياة التوكنات](#23-المخطط-التسلسلي-الكامل-لدورة-حياة-التوكنات)
   - [المرحلة 1: إصدار الجلسة والتوكنات عند تسجيل الدخول](#24-المرحلة-1-إصدار-الجلسة-والتوكنات-عند-تسجيل-الدخول)
   - [المرحلة 2: استخدام الـ Access Token في الطلبات المحمية](#25-المرحلة-2-استخدام-الـ-access-token-في-الطلبات-المحمية)
   - [المرحلة 3: تجديد وتدوير التوكن (Refresh Token Rotation) وكشف الاختراق](#26-المرحلة-3-تجديد-وتدوير-التوكن-refresh-token-rotation-وكشف-الاختراق)
   - [المرحلة 4: تسجيل الخروج والإبطال اللحظي للجلسات](#27-المرحلة-4-تسجيل-الخروج-والإبطال-اللحظي-للجلسات)
3. [ثانياً: شرح حُرّاس المصادقة والحماية (`Auth Guards`) بالتفصيل](#3-ثانياً-شرح-حُرّاس-المصادقة-والحماية-auth-guards-بالتفصيل)
   - [ترتيب تنفيذ الحراس في دورة حياة الطلب (Guard Pipeline)](#31-ترتيب-تنفيذ-الحراس-في-دورة-حياة-الطلب-guard-pipeline)
   - [الحارس الأول: `CookieCsrfGuard` (الحماية من هجمات CSRF)](#32-الحارس-الأول-cookiecsrfguard-الحماية-من-هجمات-csrf)
   - [الحارس الثاني: `AccessTokenGuard` (التحقق من الهوية وحالة الجلسة)](#33-الحارس-الثاني-accesstokenguard-التحقق-من-الهوية-وحالة-الجلسة)
   - [الحارس الثالث: `CustomThrottlerGuard` (تحديد معدل الطلبات والحماية من التخمين)](#34-الحارس-الثالث-customthrottlerguard-تحديد-معدل-الطلبات-والحماية-من-التخمين)
   - [الحارس الرابع: `RolesGuard` (التفويض المبني على الأدوار RBAC)](#35-الحارس-الرابع-rolesguard-التفويض-المبني-على-الأدوار-rbac)
   - [جدول ملخص مقارن لجميع الحراس والـ Decorators](#36-جدول-ملخص-مقارن-لجميع-الحراس-والـ-decorators)
   - [الفرق بين حراس المسارات (`Guards`) والتحقق التصاعدي (`Step-Up Auth`)](#37-الفرق-بين-حراس-المسارات-guards-والتحقق-التصاعدي-step-up-auth)

---

## 1. نظرة عامة على المشروع وهيكليته المعمارية

### 1.1 التقنيات الأساسية المستخدمة
- **إطار العمل وبروتوكول الويب:** `NestJS 12` مع `@nestjs/platform-fastify` (`Fastify v5`)، مع تفعيل `@fastify/cookie` و `@fastify/helmet`.
- **قاعدة البيانات الأساسية:** `PostgreSQL` عبر `TypeORM` لحفظ المستخدمين، بيانات الاعتماد، الجلسات، الحسابات المرتبطة بـ OAuth، بيانات الـ 2FA، وسجلات التدقيق الأمني (`auth_audit_logs`).
- **إدارة الحالة الفورية والعمليات الذرية:** `Redis` (`ioredis`) مدعوم بسكربتات `Lua` ذرية (`Atomic Lua Scripts`) لإدارة التوكنات النشطة، أقفال محاولات الدخول، رموز التحقق `OTP`، وتحديات المصادقة الثنائية.
- **التشفير وحماية الأسرار:**
  - `Argon2id` لتجزئة كلمات المرور (`CredentialsModule`).
  - `RS256` (مفاتيح غير متماثلة Private/Public RSA مع دعم `kid` لتدوير المفاتيح) لتوقيع الـ Access Tokens.
  - `HMAC-SHA256` مع مفاتيح `Pepper` ذات إصدارات (`PepperService`) لتجزئة الـ Refresh Tokens وأكواد الاسترداد ورموز `OTP`.
  - `AES-256-GCM` لتشفير أسرار `TOTP` قبل تخزينها.
- **الطوابير والبريد والترجمة:** `BullMQ` + `Nodemailer` لإرسال رسائل البريد في الخلفية، و `nestjs-i18n` لدعم اللغتين العربية (`ar`) والإنجليزية (`en`)، مع توثيق كامل للعقود في [`../openapi.json`](../openapi.json) (`39` عملية HTTP عبر `35` مساراً تحت البادئة `/api/v1`).

### 1.2 الهيكلة المعمارية للوحدات (`Modules`)

ينقسم التطبيق في [`app.module.ts`](../src/app.module.ts) إلى ثلاث طبقات واضحة تمنع الاعتماديات الدائرية (`0 Circular Dependencies`):

```mermaid
flowchart TD
  App["AppModule (src/app.module.ts)"]
  App --> Common["CommonModule (Filters, Pipes, Interceptors, Logger)"]
  App --> Infra["Infrastructure Layer (Database, Redis, JWT, Cookies, Throttler, Queue)"]
  App --> IAM["IamModule (src/modules/iam/iam.module.ts)"]
  App --> Health["HealthModule (/api/v1/health*)"]

  IAM --> Auth["AuthModule (تسجيل، دخول، تحديث، استعادة كلمة المرور)"]
  IAM --> Users["UsersModule (الملف الشخصي، تغيير الإيميل، إعدادات الأمان)"]
  IAM --> Sessions["SessionsModule (إدارة الجلسات وإبطالها)"]
  IAM --> Creds["CredentialsModule (التحقق من كلمات المرور بـ Argon2)"]
  IAM --> Otp["OtpModule (رموز التحقق عبر البريد)"]
  IAM --> Totp["TotpModule (المصادقة الثنائية RFC 6238 وأكواد الاسترداد)"]
  IAM --> OAuth["OAuthModule (الدخول والربط عبر Google OAuth 2.0)"]
  IAM --> Audit["AuditModule (تسجيل الأحداث الأمنية)"]
  IAM --> Admin["AdminModule (لوحة سجلات التدقيق للمشرفين)"]
```

- **`IamModule` ([`iam.module.ts`](../src/modules/iam/iam.module.ts)):** يجمّع وحدات الهوية التسع في سياق محدود واحد (`Bounded Context`)، ولا يُصدِّر للخارج سوى `AuthModule` و `UsersModule`.
- **المزايا الوظيفية المكتملة في المشروع:**
  1. التسجيل على 3 مراحل مع التحقق من البريد عبر `OTP` وكوكي `__Host-signup_token`.
  2. تسجيل الدخول بكلمة المرور أو عبر حساب **Google OAuth 2.0 / OIDC** (وربط/فصل حساب Google من الإعدادات).
  3. المصادقة الثنائية (`TOTP 2FA`) عبر تطبيقات المصادقة مع `10` أكواد استرداد للطوارئ (`Recovery Codes`).
  4. إدارة الجلسات والأجهزة النشطة (عرض الأجهزة وإلغاء جلسة محددة أو جميع الجلسات الأخرى).
  5. استعادة وتغيير كلمة المرور وتغيير البريد الإلكتروني وحذف الحساب مع التحقق التصاعدي (`Step-Up Verification`).
  6. سجل تدقيق أمني شامل (`AdminAuthAuditController`) مخصص لصلاحيات `admin` و `super_admin`.

---

## 2. أولاً: دورة حياة الـ Access Token والـ Refresh Token بالتفصيل

### 2.1 لماذا التصميم الهجين (Hybrid Stateless + Stateful)؟

في الأنظمة التقليدية التي تعتمد على `JWT` فقط دون حالة، يظل الـ Access Token صالحاً حتى ينتهي وقته حتى لو سجل المستخدم خروجه أو سُرق جهازه. وفي المقابل، استعلام قاعدة البيانات `PostgreSQL` في كل طلب يشكّل عبئاً كبيراً.

لذلك يعتمد هذا المشروع **تصميماً هجيناً ذكياً**:
1. **PostgreSQL (`user_sessions`)** هو مصدر الحقيقة الدائم لدورة حياة الجلسة وتدوير الـ Refresh Token.
2. **Redis (`AuthStateService`)** يحتفظ بمرآة خفيفة وسريعة جداً (`O(1)`) لمعرّف الـ Access Token النشط حالياً (`activeJti`) وحاجز الإبطال (`revoked fence`) لكل جلسة، مما يسمح **بإبطال أي Access Token في نفس اللحظة** دون لمس PostgreSQL في الطلبات اليومية.

---

### 2.2 مقارنة شاملة بين الـ Access Token والـ Refresh Token

| وجه المقارنة | الـ Access Token | الـ Refresh Token |
|---|---|---|
| **الغرض الأساسي** | مصادقة طلبات الـ API المحمية (`Bearer Auth`) | تجديد الـ Access Token بصمت دون إعادة إدخال كلمة المرور |
| **البنية والصيغة** | `JWT` موقّع بخوارزمية غير متماثلة `RS256` ويحمل `kid` في الترويسة | توكن معتم (`Opaque`) مكوّن من جزأين: `<locator>.<secret>` بترميز `base64url` |
| **محتوى البيانات** | Claims: `sub` (`userId`)، `sid` (`sessionId`)، `role`، `jti`، `iat`، `exp`، `iss`، `aud` | `locator` (`16` بايت عشوائي للبحث الفوري) + `secret` (`32` بايت عشوائي عالي الإنتروبيا) |
| **العمر الافتراضي (TTL)** | قصير وثابت: **`600` ثانية (`10` دقائق)** (`JWT_ACCESS_TTL_SECONDS`) | محكوم بسقفين: صلاحية الخمول (`JWT_REFRESH_TOKEN_EXPIRES_IN`) والسقف المطلق للجلسة (`SESSION_ABSOLUTE_TTL`) |
| **مكان الحفظ عند العميل** | في ذاكرة التطبيق فقط (`In-Memory`) — لا يُحفظ في `localStorage` | في كوكي `HttpOnly` محمية (`COOKIE_NAME` مثل `__Secure-iam_rt`، بمسار `Path=/` و `Secure`) |
| **طريقة الإرسال للخادم** | هيدر `Authorization: Bearer <accessToken>` | يُرسَل تلقائياً من المتصفح في الكوكي عند استدعاء `POST /api/v1/auth/refresh` |
| **طريقة التخزين في الخادم** | لا يُحفَظ نص التوكن؛ يُحفَظ فقط معرّفه `jti` في Redis بالمفتاح `auth:at:{sid}` | يُحفَظ الـ `locator` نصياً للفهرسة، بينما يُجزَّأ الـ `secret` بـ `HMAC-SHA256 + Pepper` (`refresh_token_hash`) في PostgreSQL |

---

### 2.3 المخطط التسلسلي الكامل لدورة حياة التوكنات

```mermaid
sequenceDiagram
  autonumber
  participant C as "العميل (Browser / Frontend)"
  participant API as "خادم NestJS (Auth & Guards)"
  participant DB as "PostgreSQL (user_sessions)"
  participant R as "Redis (AuthStateService)"

  Note over C,R: 1. تسجيل الدخول وإصدار الجلسة (AuthSessionIssuer)
  C->>API: POST /api/v1/auth/login (مع هيدر Origin)
  API->>DB: إنشاء سجل جلسة (locator + HMAC-Pepper Hash للـ secret)
  API->>API: توقيع Access Token (RS256) بمعرّف فريد jti_1
  API->>R: Lua: فحص عدم وجود auth:revoked:{sid} ثم كتابة auth:at:{sid} = jti_1
  API-->>C: 200 OK (Body: accessToken jti_1) + Set-Cookie: HttpOnly (locator.secret_1)

  Note over C,R: 2. استدعاء مسار محمي (AccessTokenGuard)
  C->>API: GET /api/v1/users/me (Authorization: Bearer jti_1)
  API->>API: التحقق من توقيع RS256 وصلاحية الوقت والـ kid
  API->>R: MGET auth:at:{sid}, auth:revoked:{sid}
  R-->>API: activeJti == jti_1 && revoked == false
  API-->>C: 200 OK (بيانات المستخدم)

  Note over C,R: 3. انتهاء صلاحية الـ Access Token وتدوير الـ Refresh Token (RefreshService)
  C->>API: POST /api/v1/auth/refresh (Cookie: locator.secret_1 + Origin)
  API->>DB: البحث بـ locator والتحقق من secret_1 مقابل refresh_token_hash
  API->>DB: تدوير ذري: نقل هاش secret_1 إلى previous_refresh_token_hash وحفظ هاش secret_2
  API->>API: توقيع Access Token جديد بمعرّف jti_2
  API->>R: تحديث auth:at:{sid} = jti_2 (إبطال jti_1 فوراً)
  API-->>C: 200 OK (Body: accessToken jti_2) + Set-Cookie: HttpOnly (locator.secret_2)

  Note over C,R: 4. تسجيل الخروج والإبطال اللحظي (Logout & Revocation Fence)
  C->>API: POST /api/v1/auth/logout (Authorization: Bearer jti_2 + Origin)
  API->>DB: تحديث revoked_at و revoke_reason = 'logout' + تسجيل Audit Log
  API->>R: SET auth:revoked:{sid} = 1 (EX 660s) + DEL auth:at:{sid}
  API-->>C: 204 No Content + Clear-Cookie (مسح كوكي التحديث)
```

---

### 2.4 المرحلة 1: إصدار الجلسة والتوكنات عند تسجيل الدخول

سواء تم الدخول عبر كلمة المرور (`POST /api/v1/auth/login`)، أو بعد إتمام تحدي `2FA` (`/auth/login/verify` أو `/auth/login/recovery`)، أو إكمال التسجيل (`/auth/signup/complete`)، أو تبادل كود Google OAuth (`/auth/oauth/exchange`)، تمر عملية الإصدار عبر خدمة موحدة هي [`AuthSessionIssuer`](../src/modules/iam/auth/services/auth-session-issuer.service.ts):

1. **بناء الجلسة داخل معاملة قاعدة البيانات (`createSessionWithin`)**:
   - يولّد النظام `refreshLocator` بحجم `16` بايت عشوائي، و `refreshSecret` بحجم `32` بايت عشوائي.
   - يقوم [`PepperService`](../src/infrastructure/crypto/services/pepper.service.ts) بتجزئة الـ `refreshSecret` لغرض `HashPurpose.REFRESH_TOKEN` مع حفظ رقم إصدار الـ Pepper (`pepperVersion`).
   - يحسب وقت انتهاء الجلسة بحيث لا يتجاوز أبداً السقف المطلق:
     - `idleExpiresAt = now + JWT_REFRESH_TOKEN_EXPIRES_IN`
     - `absoluteExpiresAt = now + SESSION_ABSOLUTE_TTL`
     - `expiresAt = min(idleExpiresAt, absoluteExpiresAt)`
   - يحفظ السجل في جدول `user_sessions` ([`user-session.entity.ts`](../src/modules/iam/sessions/entities/user-session.entity.ts)) شاملاً بيانات الجهاز وعنوان الـ IP، ثم يوقّع الـ Access Token عبر [`CustomJwtService.issueAccessToken`](../src/infrastructure/jwt/custom-jwt.service.ts).

2. **التفعيل الذري في Redis وضبط الكوكي (`finalize`)**:
   - يستدعي `AuthStateService.setActiveJtiUnlessRevoked(sessionId, jti, ttlSeconds)` ([`auth-state.service.ts`](../src/infrastructure/redis/services/auth-state.service.ts)) الذي ينفّذ سكربت `Lua` ذرياً في Redis:
     - يفحص أولاً: هل يوجد مفتاح الحظر `auth:revoked:{sid}`؟ إذا كان موجوداً يرفض التفعيل (`return 0`).
     - إذا لم يكن موجوداً، يكتب المفتاح `auth:at:{sid}` بقيمة `jti` وبصلاحية انتهاء تساوي الثواني المتبقية في الـ Access Token.
   - يرسل كوكي التحديث بالقيمة المركّبة `${refreshLocator}.${refreshSecret}` عبر [`CookieService.setRefreshToken`](../src/infrastructure/cookies/cookie.service.ts) بخصائص `HttpOnly`, `Secure` (في الإنتاج أو عند تفعيل `COOKIE_SECURE`)، و `SameSite`.
   - يعيد في جسم الاستجابة (`JSON Envelope`) الكائن: `{ accessToken, expiresAt, expiresInSeconds: 600 }`.

3. **التعويض التلقائي عند الأعطال (`compensateSession`)**:
   - إذا نجح حفظ الجلسة في PostgreSQL ولكن تعطل Redis أو فشلت عملية التفعيل في `finalize`، يستدعي النظام تلقائياً `compensateSession(sessionId)` لإلغاء الجلسة في قاعدة البيانات بالسبب `SUSPICIOUS_ACTIVITY` ويرجع `503 Service Unavailable` إذا كان السبب عطل Redis، مما يمنع بقاء أي جلسة غير متزامنة.

---

### 2.5 المرحلة 2: استخدام الـ Access Token في الطلبات المحمية

عند إرسال العميل أي طلب إلى مسار محمي مرفقاً بهيدر `Authorization: Bearer <accessToken>`:
1. يتحقق [`CustomJwtService.verifyAccessToken`](../src/infrastructure/jwt/custom-jwt.service.ts) من:
   - وجود معرّف المفتاح `kid` في ترويسة التوكن، ويجلب المفتاح العام المناظر من `JWT_PUBLIC_KEY_PEM` (أو من خريطة `JWT_PREVIOUS_PUBLIC_KEYS` لدعم تدوير مفاتيح التوقيع دون قطع جلسات المستخدمين الحاليين).
   - صحة توقيع `RS256`، تطابق `JWT_ISSUER` و `JWT_AUDIENCE`، وعدم تجاوز عمر التوكن `600` ثانية أو انحراف ساعة الإصدار (`JWT_FUTURE_IAT_SKEW_SECONDS = 30`).
   - إذا انتهى وقت التوكن زمنياً، يرمي الكود المحدد `401 AUTH_TOKEN_EXPIRED` ليعلَم الفرونت إند أن عليه طلب `/api/v1/auth/refresh`.
2. يستعلم [`AccessTokenGuard`](../src/modules/iam/auth/guards/access-token.guard.ts) من Redis عبر أمر `MGET` واحد (`authState.getSnapshot(payload.sid)`):
   - إذا كانت الجلسة ملغاة (`revoked === true`) أو كان `activeJti` غير موجود أو لا يطابق `payload.jti` القادم في التوكن، يُرفض الطلب فوراً بـ `401 AUTH_TOKEN_INVALID` حتى لو لم تنتهِ الدقائق العشر للتوكن!

---

### 2.6 المرحلة 3: تجديد وتدوير التوكن (Refresh Token Rotation) وكشف الاختراق

تُدار هذه العملية بالكامل في [`RefreshService.refresh`](../src/modules/iam/auth/services/refresh.service.ts) عبر المسار `POST /api/v1/auth/refresh`:

```mermaid
flowchart TD
  Start["استلام POST /api/v1/auth/refresh مع الكوكي locator.secret"] --> Parse{"هل صيغة locator.secret صالحة والجلسة نشطة والمستخدم ACTIVE؟"}
  Parse -- "لا" --> Invalid["401 AUTH_REFRESH_INVALID"]
  Parse -- "نعم" --> CheckCurr{"هل يطابق الـ secret هاش الجلسة الحالي (refreshTokenHash)؟"}

  CheckCurr -- "نعم (مسار التدوير الطبيعي)" --> RotateDB["توليد nextSecret وتدوير الهاش داخل Transaction + إصدار Access Token بـ jti جديد"]
  RotateDB --> WriteRedis{"تحديث auth:at:{sid} في Redis بالـ jti الجديد"}
  WriteRedis -- "نجاح" --> SendNew["ضبط كوكي locator.nextSecret وإرجاع الـ Access Token الجديد (200 OK)"]
  WriteRedis -- "فشل اتصال Redis" --> Rollback["استرجاع الهاش السابق في DB (restoreRefreshToken) + حذف المفتاح من Redis -> 503"]

  CheckCurr -- "لا" --> CheckPrev{"هل يطابق الهاش السابق (previousRefreshTokenHash)؟"}
  CheckPrev -- "لا" --> Invalid
  CheckPrev -- "نعم (إعادة استخدام توكن قديم!)" --> Grace{"هل مضى أقل من REUSE_GRACE_SECONDS منذ rotatedAt؟"}
  Grace -- "نعم (سباق تبويبات متزامن)" --> Race["409 AUTH_REFRESH_RACE (دون إلغاء الجلسة)"]
  Grace -- "لا (اشتباه سرقة التوكن!)" --> Reuse["إبطال الجلسة فوراً (REUSE_DETECTED) + سجل أمني CRITICAL -> 401 AUTH_REFRESH_REUSED"]
```

أهم الآليات الهندسية في هذه المرحلة:
1. **البحث المفهرس بدون كشف الأسرار:** يُستخدَم `locator` فقط لجلب صف الجلسة من PostgreSQL عبر الفهرس الفريد `user_sessions_refresh_locator_uq`، ثم تُقارن تجزئة `presentedSecret` زمنياً بثبات (`Timing-safe`) عبر `PepperService.verify`.
2. **التدوير الذري في كل استخدام (`Single-Use Rotation`):** يحتفظ `locator` بقيمته طوال عمر الجلسة، بينما يتغير `secret` في كل عملية تحديث ناجحة، ويُنقل الهاش القديم إلى الحقل `previous_refresh_token_hash` مع ختم وقت التدوير في `rotated_at`، وتمديد `expiresAt` دون تجاوز `absoluteExpiresAt`.
3. **التفريق الذكي بين سباق الشبكة وسرقة التوكن:**
   - **حالة السباق (`409 AUTH_REFRESH_RACE`):** إذا فتح المستخدم عدة تبويبات وأرسلت طلبَي تحديث بالتزامن بنفس الكوكي القديمة خلال نافذة السماح `REUSE_GRACE_SECONDS` (أو تعارض التحديث الشرطي في قاعدة البيانات)، لا يُعاقب المستخدم بإلغاء جلسته، بل يُعاد `409 AUTH_REFRESH_RACE`.
   - **حالة سرقة التوكن (`401 AUTH_REFRESH_REUSED`):** إذا قُدِّم الـ `secret` السابق **بعد** انقضاء نافذة السماح (سواء سرقه مهاجم واستخدمه بعد المستخدم، أو استخدمه المهاجم أولاً ثم حاول المستخدم الأصلي التحديث)، يكتشف النظام التطابق مع `previous_refresh_token_hash` فيبطل الجلسة على الفور (`SessionRevokeReason.REUSE_DETECTED`)، ويكتب سجلاً أمنياً بدرجة خطورة قصوى `AuthAuditSeverity.CRITICAL`، ويرفض الطلب بـ `401 AUTH_REFRESH_REUSED`.
4. **الاسترجاع الذاتي عند تعطل Redis (`Compensation / Recovery`):** إذا التزمت معاملة PostgreSQL بتدوير الهاش ولكن فشل Redis في حفظ الـ `jti` الجديد، يستدعي النظام `sessionsService.restoreRefreshToken` لإعادة الهاش القديم في قاعدة البيانات كما كان قبل الطلب، ويحذف المفتاح النشط من Redis، ويرمي `503 Service Unavailable` حتى يتمكن العميل من إعادة المحاولة لاحقاً بنفس الكوكي دون أن تنكسر جلسته!

---

### 2.7 المرحلة 4: تسجيل الخروج والإبطال اللحظي للجلسات

تتم عملية الإبطال عبر [`RefreshService.logout`](../src/modules/iam/auth/services/refresh.service.ts) أو عبر مسارات [`SessionsController`](../src/modules/iam/sessions/sessions.controller.ts) (`DELETE /api/v1/sessions` و `DELETE /api/v1/sessions/:id`) أو تلقائياً عند العمليات الأمنية الحساسة:

1. **تحديث PostgreSQL وسجل التدقيق:** داخل معاملة واحدة (`Transaction`)، يُختم `revoked_at` وسبب الإلغاء `revoke_reason` (مثل `logout`، `password_changed`، `password_reset`، `email_changed`، `two_factor_disabled`، `reuse_detected`، `account_deleted`) ويُسجَّل حدث التدقيق.
2. **كتابة حاجز الإبطال في Redis (`SessionRevocationWriter`):**
   - تقوم خدمة [`SessionRevocationWriter`](../src/modules/iam/sessions/services/session-revocation-writer.service.ts) (على دفعات مع إعادة المحاولة `3` مرات بـ Exponential Backoff) بتنفيذ خطوتين لكل جلسة ملغاة:
     1. كتابة مفتاح الحظر `auth:revoked:{sid} = "1"` بمدة بقاء `660` ثانية (`JWT_ACCESS_TTL_SECONDS + 60`) لضمان سد أي فجوة زمنية أو تزامن مع إصدار توكن جديد.
     2. حذف المفتاح النشط `auth:at:{sid}` فوراً.
3. **مسح الكوكي من المتصفح:** يستدعي الخادم `cookieService.clearRefreshToken(reply)` لحذف كوكي الـ Refresh Token عند العميل.

---

## 3. ثانياً: شرح حُرّاس المصادقة والحماية (`Auth Guards`) بالتفصيل

### 3.1 ترتيب تنفيذ الحراس في دورة حياة الطلب (Guard Pipeline)

في ملف [`src/app.module.ts`](../src/app.module.ts)، تم تسجيل ثلاثة حراس عالميين (`Global APP_GUARD`) بترتيب مدروس بعناية، يليهم الحارس الرابع `RolesGuard` على مستوى المتحكمات والمسارات الإدارية:

```mermaid
flowchart TD
  Req["وصول الطلب إلى خادم Fastify / NestJS"]
  Req --> G1["1. CookieCsrfGuard (حارس عالمي APP_GUARD #1)"]
  G1 -- "رفض: غياب أو عدم تطابق Origin في طلب كوكي مغيّر للحالة" --> E403A["403 AUTH_ORIGIN_REQUIRED"]
  G1 -- "سماح" --> G2["2. AccessTokenGuard (حارس عالمي APP_GUARD #2)"]

  G2 -- "مسار يحمل @Public()" --> G3["3. CustomThrottlerGuard (حارس عالمي APP_GUARD #3)"]
  G2 -- "مسار محمي: فحص RS256 JWT + Redis Snapshot" --> CheckAT{"هل التوكن والجلسة صالحان؟"}
  CheckAT -- "انتهت مدته" --> E401Exp["401 AUTH_TOKEN_EXPIRED"]
  CheckAT -- "مفقود / مزور / ملغى" --> E401Inv["401 AUTH_TOKEN_INVALID"]
  CheckAT -- "Redis متوقف" --> E503["503 SERVICE_UNAVAILABLE"]
  CheckAT -- "صالح: حقن request.user" --> G3

  G3 -- "تجاوز حد الطلبات (user:id أو guest:ip:fp)" --> E429["429 RATE_LIMITED (+ Retry-After)"]
  G3 -- "ضمن الحد المسموح" --> G4["4. RolesGuard (على مسارات @AdminController / @Roles)"]

  G4 -- "الدور غير مخوّل" --> E403B["403 AUTHZ_FORBIDDEN"]
  G4 -- "سماح (أو المسار لا يتطلب @Roles)" --> Pipe["CustomValidationPipe -> Controller -> Service"]
```

#### لماذا هذا الترتيب بالتحديد؟
1. **`CookieCsrfGuard` أولاً:** يرفض أي طلب خارجي خبيث (`Cross-Origin`) يحاول استغلال الكوكيز قبل أن يستهلك الخادم أي موارد في فك تشفير `JWT` أو الاتصال بـ `Redis` أو احتساب حصص التقييد.
2. **`AccessTokenGuard` ثانياً (قبل الـ Throttler!):** عندما ينجح التحقق من التوكن، يقوم الحارس بحقن `request.user = { userId, sessionId, role }`. وبفضل وجوده قبل `CustomThrottlerGuard`، يستطيع حارس تحديد المعدل تمييز المستخدم المصادق وتقييده بمعرّفه `user:<userId>` بدلاً من خلطه مع مستخدمين آخرين خلف نفس الـ IP!
3. **`CustomThrottlerGuard` ثالثاً:** يحمي منطق الأعمال وقاعدة البيانات من الإغراق والـ Brute Force قبل وصول الطلب إلى الـ Controller.
4. **`RolesGuard` رابعاً:** يعتمد مباشرةً على `request.user.role` الذي جهّزه وأكّده `AccessTokenGuard` مسبقاً.

---

### 3.2 الحارس الأول: `CookieCsrfGuard` (الحماية من هجمات CSRF)

- **الملف المصدري:** [`src/modules/iam/auth/guards/cookie-csrf.guard.ts`](../src/modules/iam/auth/guards/cookie-csrf.guard.ts)
- **نطاق التسجيل:** حارس عالمي (`APP_GUARD` رقم `1` في `AppModule`).
- **المشكلة الأمنية التي يعالجها:** المتصفح يرسل كوكيز المصادقة تلقائياً مع الطلبات؛ كما أن مهاجماً قد يحاول تنفيذ هجوم **Login CSRF** لإجبار متصفح الضحية على تسجيل الدخول بحساب المهاجم.
- **آلية العمل خطوة بخطوة:**
  1. **تخطي طرق القراءة الآمنة:** إذا كانت طريقة الطلب `GET` أو `HEAD` أو `OPTIONS`، يعيد `true` فوراً.
  2. **تحديد ما إذا كان الطلب يتعامل مع كوكيز المصادقة:** يفحص شرطين:
     - **الشرط الأول (`hasCookieAuth`):** هل يحمل الطلب أياً من الكوكيز الحساسة التالية؟
       - كوكي التحديث (`COOKIE_NAME` مثل `__Secure-iam_rt`)
       - كوكي إكمال التسجيل (`__Host-signup_token`)
       - كوكيز معاملات وتبادل OAuth (`oauth_tx`، `__Secure-oauth_tx`، `oauth_handoff`، `__Secure-oauth_handoff`)
     - **الشرط الثاني (`setsAuthCookie`):** هل الطلب عبارة عن `POST` لأحد المسارات التي **تُصدِر وتزرع** كوكي مصادقة جديدة؟ وهي:
       - `/auth/login`، `/auth/login/verify`، `/auth/login/recovery`
       - `/auth/signup/verify`
       - `/auth/refresh`
       - `/auth/oauth/exchange`
       - `/users/me/oauth/:provider/link/start`
  3. **الإعفاء الآمن لطلبات Bearer الصرفة:** إذا لم يتحقق أيٌّ من الشرطين (مثل طلب من تطبيق جوال أو استدعاء API بـ `Bearer` فقط دون إرسال كوكيز)، يعيد `true`.
  4. **التحقق الصارم من هيدر `Origin`:** إذا تحقق أحد الشرطين، يجب أن يحتوي الطلب على هيدر `Origin` يطابق بعد تطبيعه (`new URL(origin).origin`) إحدى القيم المصرّح بها في متغيرات البيئة (`APP_URL` و `CORS_ORIGINS`).
  5. **قرار الرفض:** عند غياب `Origin` أو عدم تطابقه، يرمي الحارس فوراً `403 Forbidden` بكود الخطأ `AUTH_ORIGIN_REQUIRED`. *(ملاحظة للمطورين: عند اختبار هذه المسارات عبر Postman أو `curl`، يجب إرسال هيدر `Origin` مطابق لـ `APP_URL` يدوياً).*

---

### 3.3 الحارس الثاني: `AccessTokenGuard` (التحقق من الهوية وحالة الجلسة)

- **الملف المصدري:** [`src/modules/iam/auth/guards/access-token.guard.ts`](../src/modules/iam/auth/guards/access-token.guard.ts)
- **نطاق التسجيل:** حارس عالمي (`APP_GUARD` رقم `2` في `AppModule`) — أي أن **جميع مسارات النظام محمية افتراضياً (`Secure by Default`)** ما لم يُصرَّح بعكس ذلك.
- **الـ Decorators المرتبطة به:**
  - [`@Public()`](../src/common/decorators/public.decorator.ts): يُوضَع على المسارات المفتوحة للضيوف (مثل `/auth/login`، `/auth/signup/*`، `/auth/refresh`، `/auth/password-reset/*`، `/health*`) ليتخطى الحارس فحص الـ Bearer Token.
  - [`@CurrentUser()`](../src/common/decorators/current-user.decorator.ts): يُستخدَم داخل دوال الـ Controllers لاستلام كائن `request.user` الجاهز أو حقل محدد منه (مثل `@CurrentUser('userId')` أو `@CurrentUser('sessionId')`).
- **آلية العمل خطوة بخطوة (للمسارات غير الموسومة بـ `@Public()`):**
  1. **استخراج التوكن:** يقرأ `request.headers.authorization` ويتأكد أنه يطابق النمط `Bearer <token>`. إذا كان مفقوداً أو بصيغة خاطئة، يرمي `401 Unauthorized` (`AUTH_TOKEN_INVALID`).
  2. **التحقق التشفيري والزمني (`jwt.verifyAccessToken`):** يتحقق من المفتاح العام عبر `kid`، خوارزمية `RS256`، الـ `issuer` والـ `audience`، وبنية الـ Claims (`sub`, `sid`, `role`, `jti`).
     - إذا انتهت صلاحيته الزمنية (`TokenExpiredError`) -> يرمي `401 AUTH_TOKEN_EXPIRED`.
     - أي خلل آخر في التوقيع أو البنية -> يرمي `401 AUTH_TOKEN_INVALID`.
  3. **التحقق من الحالة الفورية في Redis (`authState.getSnapshot(payload.sid)`):**
     - إذا فشل الاتصال بـ Redis (`RedisUnavailableError`) -> يطبق مبدأ **الإغلاق الآمن (`Fail-Closed`)** ويرمي `503 Service Unavailable` بدلاً من المخاطرة بقبول توكن لجلسة ملغاة!
     - إذا كانت الجلسة ملغاة (`authState.revoked === true`)، أو لا يوجد توكن نشط (`activeJti === null`)، أو أن معرّف التوكن القادم `payload.jti` لا يساوي `activeJti` المحفوظ في Redis -> يرمي `401 AUTH_TOKEN_INVALID`.
  4. **ربط المستخدم بالطلب:** يضع الكائن `{ userId: payload.sub, sessionId: payload.sid, role: payload.role }` داخل `request.user` ويسمح بمرور الطلب.

---

### 3.4 الحارس الثالث: `CustomThrottlerGuard` (تحديد معدل الطلبات والحماية من التخمين)

- **الملف المصدري:** [`src/common/guards/custom-throttler.guard.ts`](../src/common/guards/custom-throttler.guard.ts)
- **نطاق التسجيل:** حارس عالمي (`APP_GUARD` رقم `3` في `AppModule`) يرث من `ThrottlerGuard` الخاص بـ `@nestjs/throttler` مع تخزين الموزّع في Redis.
- **الـ Decorators المرتبطة به:**
  - [`@AuthThrottle(...)`](../src/common/decorators/auth-throttle.decorator.ts): يحدد دِلاء التقييد المتخصصة (`auth*` buckets مثل تقييد محاولات الدخول، إرسال الـ OTP، أو العمليات الحساسة) بحيث لا تُطبَّق هذه الدلاء الصارمة إلا على المسارات الموسومة بها.
  - `@SkipThrottle()`: يتخطى تحديد المعدل على مسارات مراقبة البنية التحتية (`HealthController`).
- **آلية التتبع الذكي للعميل (`getTracker`):**
  - **للمستخدم المسجّل (`req.user?.userId` موجود):** يستخدم المفتاح `user:<userId>`، مما يضمن عدالة التقييد لكل حساب مستقل حتى لو اشترك آلاف الموظفين أو الطلاب في عنوان IP مؤسسي واحد.
  - **للزائر غير المسجّل (`Guest`):** يولّد بصمة مركّبة `guest:<ip>:<sha256(deviceFingerprint)>` تجمع عنوان الـ IP مع تجزئة `SHA-256` لمعلومات الجهاز (`X-Device-Id`, `userAgent`, المتصفح، نظام التشغيل، ونوع الجهاز).
- **قرار الرفض:** عند تجاوز الحد المسموح، يرمي استثناءً موحداً `429 Too Many Requests` (`RATE_LIMITED`) متضمناً ترويسة `Retry-After` بالثواني.

---

### 3.5 الحارس الرابع: `RolesGuard` (التفويض المبني على الأدوار RBAC)

- **الملف المصدري:** [`src/common/guards/roles.guard.ts`](../src/common/guards/roles.guard.ts)
- **نطاق التسجيل:** يُطبَّق على مستوى المتحكمات الإدارية عبر الـ Decorator المركّب [`@AdminController(...)`](../src/modules/iam/admin/decorators/admin-controller.decorator.ts) أو عبر `@UseGuards(RolesGuard)`.
- **الأدوار المعرّفة في النظام (`SystemRoleEnum`):**
  1. `USER` (`'user'`): الدور الافتراضي لكل مستخدم جديد؛ يمتلك صلاحية الوصول لجميع مسارات الحساب والجلسات الخاصة به فقط.
  2. `ADMIN` (`'admin'`): يمتلك صلاحيات المستخدم العادي بالإضافة إلى **عرض وقراءة** سجلات التدقيق الأمني (`GET /api/v1/admin/auth-audit` و `GET /api/v1/admin/auth-audit/:id`).
  3. `SUPER_ADMIN` (`'super_admin'`): يمتلك جميع صلاحيات `admin` بالإضافة إلى الصلاحية التدميرية **لحذف** سجلات التدقيق الفردية (`DELETE /api/v1/admin/auth-audit/:id`).
- **آلية العمل وأولوية الـ Decorators:**
  1. يقرأ البيانات الوصفية للأدوار عبر `reflector.getAllAndOverride(Roles, [context.getHandler(), context.getClass()])`.
     - هذا يعني أن وضع `@Roles(SystemRoleEnum.SUPER_ADMIN)` فوق دالة معينة (مثل دالة الحذف `DELETE`) **يتجاوز (Overrides)** القائمة الافتراضية `[ADMIN, SUPER_ADMIN]` الموضوعة على الـ Controller عبر `@AdminController`!
  2. إذا لم يكن المسار مقيداً بأدوار، يعيد `true`.
  3. إذا لم يكن `request.user` موجوداً، يرمي `401 Unauthorized`.
  4. يقارن `request.user.role` بقائمة الأدوار المطلوبة؛ فإذا لم يكن ضمنها، يرفض الطلب بـ `403 Forbidden` (`AUTHZ_FORBIDDEN`).

---

### 3.6 جدول ملخص مقارن لجميع الحراس والـ Decorators

| الترتيب | اسم الحارس (`Guard`) | طريقة التفعيل | الـ Decorators المؤثرة | ماذا يفحص؟ | أكواد الخطأ عند الرفض |
|:---:|---|---|---|---|---|
| **1** | `CookieCsrfGuard` | عالمي (`APP_GUARD`) | لا يتخطاه `@Public()` | مطابقة هيدر `Origin` مع `APP_URL` / `CORS_ORIGINS` عند وجود أو إصدار كوكي مصادقة في طلبات غير القراءة | `403 AUTH_ORIGIN_REQUIRED` |
| **2** | `AccessTokenGuard` | عالمي (`APP_GUARD`) | `@Public()` للتخطي، ويغذي `@CurrentUser()` | هيدر `Bearer` + توقيع `RS256` ومعرّف `kid` + مطابقة `activeJti` وعدم وجود `revoked` في Redis | `401 AUTH_TOKEN_INVALID`<br>`401 AUTH_TOKEN_EXPIRED`<br>`503 SERVICE_UNAVAILABLE` |
| **3** | `CustomThrottlerGuard` | عالمي (`APP_GUARD`) | `@AuthThrottle(...)`، `@SkipThrottle()` | عدد الطلبات خلال النافذة الزمنية لكل `user:<id>` أو `guest:<ip>:<hash>` | `429 RATE_LIMITED` |
| **4** | `RolesGuard` | خاص (`@AdminController` / `@UseGuards`) | `@Roles(...)`، `@AdminController(...)` | مطابقة `request.user.role` مع الأدوار المسموح بها للمسار | `401 AUTH_UNAUTHORIZED`<br>`403 AUTHZ_FORBIDDEN` |

---

### 3.7 الفرق بين حراس المسارات (`Guards`) والتحقق التصاعدي (`Step-Up Auth`)

من النقاط المعمارية المهمة في هذا المشروع التمييز بين **طبقة الحراس (`Guards`)** و **طبقة التحقق التصاعدي داخل خدمات الأعمال (`Step-Up Reauthentication`)**:

- **حراس المسارات (`AccessTokenGuard` + `RolesGuard`):** يثبتون أن الطلب قادم من جلسة نشطة وصحيحة وأن دور المستخدم يسمح له باستدعاء المسار.
- **التحقق التصاعدي (`Step-Up Auth` داخل `UsersService` / `PasswordManagementService` / `TotpService` / `OAuthModule`):** حتى لو كان لدى المستخدم `Access Token` صالح، فإن العمليات شديدة الحساسية (تغيير كلمة المرور، طلب تغيير البريد الإلكتروني، تفعيل/تعطيل `2FA`، إعادة توليد أكواد الاسترداد، ربط/فصل حساب Google، وحذف الحساب) تطلب في الـ Request DTO إعادة إدخال **كلمة المرور الحالية**، وإذا كانت المصادقة الثنائية مفعّلة (`twoFactorEnabled: true`) تطلب أيضاً **رمز `TOTP` المكوّن من 6 أرقام أو كود استرداد** (`code` XOR `recoveryCode`).
  - وعند إدخال كلمة مرور خاطئة في هذه العمليات، يرجع الخادم `401 AUTH_INVALID_CREDENTIALS` للدلالة على فشل التحقق التصاعدي دون إبطال الجلسة النشطة للمستخدم.
