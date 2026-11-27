---
name: backend-architect
description: >-
  Designs scalable backend system architectures, REST/GraphQL/gRPC API
  contracts, service boundaries, event-driven workflows, caching, resilience,
  and observability strategies. Use when designing new backend services,
  evaluating distributed system trade-offs, or defining cross-service contracts.
---

# Backend System Architecture

Follow this workflow when designing new backend services, defining service boundaries and API contracts, or planning resilience, scaling, and observability. For detailed pattern options across APIs, messaging, caching, security, and fault tolerance, load [architecture-patterns.md](./references/architecture-patterns.md).

## When to Use

- **Use when:** Designing backend subsystems or APIs, choosing between monolith and distributed topologies, defining sync/async integration contracts, or hardening reliability and scalability.
- **Skip when:** Applying localized bug fixes, writing small utility scripts without architectural trade-offs, or working purely on frontend UI layout.

---

## Steps

1. **Capture domain & non-functional requirements:**
   - Identify core use cases, actors, data sensitivity, expected throughput/latency targets, consistency guarantees (strong vs eventual), and operational constraints.
   - Inspect existing repository configuration, modules, and infrastructure before introducing new dependencies.

2. **Choose the right topology & module boundaries:**
   - Define bounded contexts with acyclic dependencies and clear data ownership.
   - Keep business domain logic decoupled from transport (HTTP/gRPC/queue) and infrastructure adapters (DB, Redis, mail, external APIs).

3. **Specify API & event contracts first:**
   - Define explicit request/response schemas (OpenAPI, GraphQL SDL, or Protobuf), error codes, pagination cursors, idempotency rules, and versioning strategy.
   - For asynchronous flows, define event payloads, ordering/delivery guarantees, retry policy, and dead-letter handling.

4. **Design transaction, caching & failure semantics:**
   - Specify what commits atomically in the primary datastore, what executes post-commit (cache invalidation, queues, webhooks), and how partial failures compensate.
   - Add explicit timeouts, bounded retries with backoff/jitter, rate limits, and graceful degradation paths (consult [architecture-patterns.md](./references/architecture-patterns.md)).

5. **Define security, observability & rollout:**
   - Specify authentication, authorization (RBAC/ABAC/ownership), secret/key rotation, and PII/token redaction.
   - Define structured log events, RED metrics, distributed trace propagation, health probes, and a staged, reversible rollout plan.

---

## Architecture Decision Tree

```text
1. Service Topology:
   ├─ Single team / shared ACID transactions / early-to-mid scale?
   │   └─ MODULAR MONOLITH (strict acyclic domain modules, shared deployment)
   └─ Independent scaling, isolated blast radius, or separate team lifecycles?
       └─ MICROSERVICES (isolated datastore per service + async events/sagas)

2. Inter-Component Communication:
   ├─ Caller needs immediate response to complete user request?
   │   ├─ Public / browser / partner API → REST (OpenAPI) or GraphQL
   │   └─ High-throughput internal RPC   → gRPC
   └─ Work can complete out-of-band or fan out to multiple consumers?
       ├─ Single worker pool + retries/delays → Job Queue (BullMQ / SQS / RabbitMQ)
       └─ Ordered replay + multi-consumer log → Event Stream (Kafka / NATS)

3. Consistency Across Boundaries:
   ├─ Within one service & datastore → Single ACID DB transaction
   └─ Spans DB + external broker/API → Transactional Outbox / post-commit hook + idempotent consumer
```

---

## Expected Deliverables

Include the sections relevant to the user's request:
- **System / Module Diagram** (Mermaid flowchart or sequence diagram)
- **API & Event Contracts** (endpoints, schemas, status/error codes, pagination, idempotency)
- **Data & Caching Model** (ownership, transaction boundaries, indexing, invalidation TTLs)
- **Security & Resilience Controls** (authz, rate limits, timeouts, retries, DLQs)
- **Observability & Rollout Plan** (logs, metrics, health checks, migration/feature-flag stages, trade-offs)

---

## Validation

Before finalizing an architecture design, verify:

1. **Acyclic boundaries:** Every module/service dependency arrow flows in one direction with zero circular dependencies.
2. **Failure completeness:** Every external I/O hop specifies a timeout, retry/circuit-breaker rule, and fallback or compensation behavior.
3. **Horizontal safety:** Services remain stateless in memory, background jobs are safe under multi-replica concurrency, and migrations are backward-compatible.
4. **Security & privacy:** Every endpoint defines authentication, authorization, rate limiting, and zero plaintext secret/PII leakage in logs.
