import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import type { EnvConfig } from '@config/env.schema.js';
import {
  AUDIT_ADMIN_DELETE_SESSION_FLAG,
  AUDIT_PRUNE_SESSION_FLAG,
} from '../constants/audit.constants.js';
import { AuthAuditLogEntity } from '../entities/auth-audit-log.entity.js';
import type { AppendAuthAuditLogInput } from '../interfaces/auth-audit.interface.js';

@Injectable()
export class AuthAuditLogRepository {
  constructor(
    @InjectRepository(AuthAuditLogEntity)
    private readonly repo: Repository<AuthAuditLogEntity>,
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async append(
    input: AppendAuthAuditLogInput,
    entityManager?: EntityManager,
  ): Promise<AuthAuditLogEntity> {
    const repository = entityManager
      ? entityManager.getRepository(AuthAuditLogEntity)
      : this.repo;
    const entity = repository.create(input);
    await repository.insert(
      entity as Parameters<Repository<AuthAuditLogEntity>['insert']>[0],
    );
    return entity;
  }

  async findAll(): Promise<AuthAuditLogEntity[]> {
    const timeoutMs = this.config.get('AUDIT_QUERY_TIMEOUT_MS', {
      infer: true,
    });
    return this.dataSource.transaction(async (em) => {
      await em.query(`SELECT set_config('statement_timeout', $1, true)`, [
        String(timeoutMs),
      ]);
      return em.getRepository(AuthAuditLogEntity).find({
        order: { createdAt: 'DESC', id: 'DESC' },
      });
    });
  }

  async findById(id: string): Promise<AuthAuditLogEntity | null> {
    return this.repo.findOne({ where: { id } });
  }

  async deleteById(id: string): Promise<boolean> {
    return this.dataSource.transaction(async (em) => {
      await em.query(`SELECT set_config($1, 'on', true)`, [
        AUDIT_ADMIN_DELETE_SESSION_FLAG,
      ]);
      const result = await em.getRepository(AuthAuditLogEntity).delete({ id });
      return (result.affected ?? 0) > 0;
    });
  }

  async pruneExpiredBatch(params: {
    cutoff: Date;
    batchSize: number;
    criticalOnly: boolean;
  }): Promise<number> {
    const severityClause = params.criticalOnly
      ? `"severity" = 'critical'`
      : `"severity" <> 'critical'`;

    return this.dataSource.transaction(async (em) => {
      await em.query(`SELECT set_config($1, 'on', true)`, [
        AUDIT_PRUNE_SESSION_FLAG,
      ]);
      const rows = (await em.query(
        `WITH batch AS (
           SELECT "id"
           FROM "auth_audit_logs"
           WHERE ${severityClause} AND "created_at" <= $1
           ORDER BY "created_at" ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         ),
         deleted AS (
           DELETE FROM "auth_audit_logs"
           WHERE "id" IN (SELECT "id" FROM batch)
           RETURNING "id"
         )
         SELECT count(*)::int AS "deletedCount" FROM deleted`,
        [params.cutoff, params.batchSize],
      )) as Array<{ deletedCount: number }>;
      return Number(rows[0]?.deletedCount ?? 0);
    });
  }
}
