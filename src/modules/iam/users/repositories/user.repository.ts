import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Paginated } from '@common/pagination/pagination.types.js';
import { BaseRepository } from '@infrastructure/database/base.repository.js';
import { paginateOffset } from '@infrastructure/database/pagination/offset-paginator.js';
import type { SortColumnMap } from '@infrastructure/database/pagination/pagination-sort.helper.js';
import type { ListAdminUsersQueryDto } from '../dtos/admin-users-query.dto.js';
import { UserEntity } from '../entities/user.entity.js';

export const ADMIN_USER_SORT_COLUMNS: SortColumnMap = {
  createdAt: {
    property: 'user.createdAt',
    column: 'user.created_at',
    cursorSafe: true,
    valueType: 'timestamptz',
    tieBreakerProperty: 'user.id',
    tieBreakerColumn: 'user.id',
    tieBreakerType: 'uuid',
  },
  email: {
    property: 'user.email',
    column: 'user.email',
    cursorSafe: false,
    valueType: 'text',
    tieBreakerProperty: 'user.id',
    tieBreakerColumn: 'user.id',
    tieBreakerType: 'uuid',
  },
  status: {
    property: 'user.status',
    column: 'user.status',
    cursorSafe: false,
    valueType: 'text',
    tieBreakerProperty: 'user.id',
    tieBreakerColumn: 'user.id',
    tieBreakerType: 'uuid',
  },
  role: {
    property: 'user.role',
    column: 'user.role',
    cursorSafe: false,
    valueType: 'text',
    tieBreakerProperty: 'user.id',
    tieBreakerColumn: 'user.id',
    tieBreakerType: 'uuid',
  },
  lastLoginAt: {
    property: 'user.lastLoginAt',
    column: 'user.last_login_at',
    cursorSafe: false,
    valueType: 'timestamptz',
    tieBreakerProperty: 'user.id',
    tieBreakerColumn: 'user.id',
    tieBreakerType: 'uuid',
  },
};

@Injectable()
export class UserRepository extends BaseRepository<UserEntity> {
  constructor(
    @InjectRepository(UserEntity)
    repo: Repository<UserEntity>,
  ) {
    super(repo);
  }

  findPaginated(query: ListAdminUsersQueryDto): Promise<Paginated<UserEntity>> {
    const qb = this.createQueryBuilder('user');

    if (query.status !== undefined) {
      qb.andWhere('user.status = :status', { status: query.status });
    }
    if (query.role !== undefined) {
      qb.andWhere('user.role = :role', { role: query.role });
    }
    if (query.search !== undefined && query.search.trim().length > 0) {
      const pattern = `%${query.search.trim()}%`;
      qb.andWhere(
        '(user.email ILIKE :search OR user.display_name ILIKE :search)',
        { search: pattern },
      );
    }

    return paginateOffset(qb, {
      page: query.page,
      limit: query.limit,
      sort: { sortBy: query.sortBy, sortOrder: query.sortOrder },
      allowlist: ADMIN_USER_SORT_COLUMNS,
      defaultSort: { sortKey: 'createdAt', direction: 'DESC' },
    });
  }

  findByIdWithRelations(id: string): Promise<UserEntity | null> {
    return this.findOne({
      where: { id },
      relations: {
        sessions: true,
        oauthAccounts: true,
      },
    });
  }
}
