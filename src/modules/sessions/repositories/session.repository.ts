import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseRepository } from '@infrastructure/database/base.repository.js';
import { UserSessionEntity } from '../entities/user-session.entity.js';
import { Repository } from 'typeorm';

@Injectable()
export class SessionRepository extends BaseRepository<UserSessionEntity> {
  constructor(
    @InjectRepository(UserSessionEntity)
    repo: Repository<UserSessionEntity>,
  ) {
    super(repo);
  }
}
