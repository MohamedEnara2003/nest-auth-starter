import {
DeepPartial,
DeleteResult,
EntityManager,
FindManyOptions,
FindOneOptions,
FindOptionsWhere,
InsertResult,
ObjectLiteral,
QueryDeepPartialEntity,
Repository,
SelectQueryBuilder,
UpdateResult,
} from 'typeorm';


export abstract class BaseRepository<T extends ObjectLiteral & { id: string }> {
  protected constructor(protected readonly repo: Repository<T>) {}

  protected getRepo(entityManager?: EntityManager): Repository<T> {
    return entityManager ? entityManager.getRepository(this.repo.target) : this.repo;
  }

  public createQueryBuilder(
    alias?: string,
    entityManager?: EntityManager,
  ): SelectQueryBuilder<T> {
    return this.getRepo(entityManager).createQueryBuilder(alias);
  }

  public create(data: DeepPartial<T>): T {
    return this.repo.create(data);
  }

  public insertMany(
    data: DeepPartial<T>[],
    entityManager?: EntityManager,
  ): Promise<InsertResult> {
    return this.getRepo(entityManager)
      .createQueryBuilder()
      .insert()
      .into(this.repo.target)
      .values(data as QueryDeepPartialEntity<T>[])
      .execute();
  }

  public save(entity: DeepPartial<T>, entityManager?: EntityManager): Promise<T> {
    return this.getRepo(entityManager).save(entity);
  }

  public find(options?: FindManyOptions<T>, entityManager?: EntityManager): Promise<T[]> {
    return this.getRepo(entityManager).find(options);
  }

  public findOne(options: FindOneOptions<T>, entityManager?: EntityManager): Promise<T | null> {
    return this.getRepo(entityManager).findOne(options);
  }

  public findAndCount(
    options?: FindManyOptions<T>,
    entityManager?: EntityManager,
  ): Promise<[T[], number]> {
    return this.getRepo(entityManager).findAndCount(options);
  }

  public update(
    id: string | string[] | FindOptionsWhere<T>,
    data: DeepPartial<T>,
    entityManager?: EntityManager,
  ): Promise<UpdateResult> {
    return this.getRepo(entityManager).update(id, data);
  }

  public deleteById(id: string, entityManager?: EntityManager): Promise<DeleteResult> {
    return this.getRepo(entityManager).delete(id);
  }

  public count(options?: FindManyOptions<T>, entityManager?: EntityManager): Promise<number> {
    return this.getRepo(entityManager).count(options);
  }

  public exists(options: FindManyOptions<T>, entityManager?: EntityManager): Promise<boolean> {
    return this.getRepo(entityManager).exists(options);
  }
}
