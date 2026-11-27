# Backend Architecture Patterns Reference

Reference catalog for the `backend-architect` skill. Consult only the sections relevant to the system under design.

---

## 1. API Design & Contract Patterns

- **RESTful APIs**: Resource modeling, idempotent HTTP methods, semantic status codes, consistent error envelopes
- **GraphQL APIs**: Schema-first vs code-first design, resolvers, mutations, subscriptions, DataLoader batching
- **gRPC Services**: Protocol Buffers, unary and streaming RPCs (server, client, bidirectional), backward-compatible field numbering
- **Real-Time Transport**: WebSockets (bidirectional, stateful connection pools) vs Server-Sent Events (unidirectional HTTP streaming with automatic reconnect)
- **Webhooks**: Outbound event delivery, HMAC signature verification, exponential retry with jitter, idempotency keys
- **Versioning**: URL prefix (`/api/v1`), header/media-type negotiation, sunset headers, and deprecation windows
- **Pagination**: Offset pagination (bounded admin tables) vs keyset/cursor pagination (`(created_at, id)` composite indexes for deep/high-write feeds)
- **Contract Governance**: OpenAPI 3.x / Protobuf / GraphQL SDL as source of truth, generated client SDKs, consumer-driven contract testing (Pact)

---

## 2. Service Boundaries & Distributed Topologies

- **Modular Monolith**: Strongly isolated domain modules sharing a process and single deployment unit; acyclic module graph and explicit public facades
- **Microservices**: Domain-Driven Design bounded contexts, independent deployability, isolated data ownership
- **Backend-for-Frontend (BFF)**: Client-tailored aggregation layers (web, mobile, partner API)
- **Strangler Fig Migration**: Incremental route/domain extraction from legacy monoliths behind a gateway
- **Saga Coordination**: Choreography (domain events) vs orchestration (central workflow coordinator) with explicit compensating actions
- **CQRS**: Separated write (command/transactional) and read (projection/denormalized) models where read/write scaling profiles diverge

---

## 3. Event-Driven & Asynchronous Processing

- **Message Queues**: BullMQ (Redis), RabbitMQ, AWS SQS, Azure Service Bus, Google Cloud Tasks (competing consumers, work distribution)
- **Event Streaming**: Apache Kafka, AWS Kinesis, NATS JetStream, Redpanda (ordered log retention, replay, multi-consumer fan-out)
- **Transactional Outbox**: Persist domain state + outbox record in one ACID DB transaction, then relay to broker asynchronously to avoid dual-write loss
- **Delivery Semantics**: At-least-once delivery paired with consumer idempotency keys and deduplication stores
- **Dead-Letter Queues (DLQ)**: Poison-message isolation, bounded retry budgets, structured failure metadata, and replay tooling
- **Scheduled Maintenance**: Distributed-safe cron/batch jobs using `FOR UPDATE SKIP LOCKED`, bounded batch sizes, and lock TTLs

---

## 4. Data Access & Caching Strategies

- **Data Access**: Repository pattern, Unit of Work / explicit `EntityManager` propagation, strict avoidance of nested connection acquisition
- **Schema Evolution**: Expand-and-contract zero-downtime migrations, reversible DDL, online index creation (`CONCURRENTLY` where applicable)
- **Query Performance**: N+1 elimination, composite index alignment with `WHERE` + `ORDER BY`, bounded `statement_timeout`, connection pool sizing
- **Caching Topologies**:
  - *Cache-Aside*: Application reads cache first, populates on miss, invalidates/updates after DB commit
  - *Read-Through / Write-Behind*: Cache layer mediates persistence for write-heavy workloads
  - *HTTP Caching*: `ETag`, `Cache-Control` (`no-store` for sensitive auth/user data; `public, max-age` for immutable/public assets)
- **Invalidation**: Explicit post-commit key eviction, versioned key namespaces, bounded TTLs with jitter to prevent cache stampedes

---

## 5. Authentication, Authorization & Security

- **Identity Protocols**: OAuth 2.1 / PKCE, OpenID Connect (OIDC), short-lived asymmetric JWT access tokens + rotating opaque/hashed refresh sessions
- **Service-to-Service Auth**: mTLS, workload identity, scoped short-lived tokens, HMAC-signed internal webhooks
- **Access Control**: RBAC (hierarchical roles), ABAC / policy engines (resource ownership, tenant isolation, step-up authentication)
- **Defense in Depth**:
  - Strict boundary schema validation (`whitelist` + reject unknown fields)
  - Origin/CSRF enforcement on cookie-authenticated endpoints (`SameSite`, `__Host-` / `__Secure-` prefixes, `Origin` allowlist)
  - Distributed rate limiting & account/IP lockout (token bucket / sliding window via Redis Lua scripts)
  - Keyed HMAC peppers & envelope encryption with key-version rotation support
  - Secret hygiene (zero raw tokens, passwords, OTPs, or PII in logs or error payloads)

---

## 6. Resilience, Fault Tolerance & Observability

- **Timeouts & Deadlines**: Explicit socket, HTTP client, queue, and database statement timeouts on every I/O hop
- **Retries**: Bounded retries with exponential backoff + jitter only on transient/idempotent operations
- **Circuit Breakers & Bulkheads**: Fast-fail isolation (Resilience4j, Opossum, Envoy outlier detection) and separate worker/connection pools per dependency
- **Graceful Degradation & Shutdown**: Liveness (`/health/live`) vs readiness (`/health/ready`) probes; drain in-flight HTTP requests and queue workers on `SIGTERM`
- **Observability Pillars**:
  - *Structured Logs*: JSON logs with server-generated `requestId` / correlation IDs and strict sensitive-field redaction
  - *Metrics*: RED metrics (Rate, Errors, Duration), queue depth/lag, DB/Redis pool saturation, SLI/SLO burn alerts
  - *Distributed Tracing*: OpenTelemetry W3C `traceparent` propagation across HTTP, DB, Redis, and background jobs
