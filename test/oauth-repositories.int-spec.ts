import { DataSource, QueryFailedError } from 'typeorm';
import { getDataSourceOptions } from '../src/infrastructure/database/data-source.js';
import { OAuthProvider } from '../src/modules/iam/oauth/enums/oauth-provider.enum.js';
import { UserCredentialEntity } from '../src/modules/iam/credentials/entities/user-credential.entity.js';
import { UserCredentialRepository } from '../src/modules/iam/credentials/repositories/user-credential.repository.js';
import { UserOAuthAccountEntity } from '../src/modules/iam/oauth/entities/user-oauth-account.entity.js';
import { UserOAuthAccountRepository } from '../src/modules/iam/oauth/repositories/user-oauth-account.repository.js';
import { UserSessionEntity } from '../src/modules/iam/sessions/entities/user-session.entity.js';
import { UserEntity } from '../src/modules/iam/users/entities/user.entity.js';

describe('OAuth account and credential repositories (PostgreSQL)', () => {
  let dataSource: DataSource;
  let oauthRepo: UserOAuthAccountRepository;
  let credentialRepo: UserCredentialRepository;

  beforeAll(async () => {
    dataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      entities: [
        UserEntity,
        UserSessionEntity,
        UserOAuthAccountEntity,
        UserCredentialEntity,
      ],
      dropSchema: true,
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    oauthRepo = new UserOAuthAccountRepository(
      dataSource.getRepository(UserOAuthAccountEntity),
    );
    credentialRepo = new UserCredentialRepository(
      dataSource.getRepository(UserCredentialEntity),
    );
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  async function createUser(email: string): Promise<UserEntity> {
    return dataSource.getRepository(UserEntity).save({ email });
  }

  it('supports CRUD, touchLastLogin with updated_at bump, existsForUser, and deletes', async () => {
    const user = await createUser('oauth-repo-1@example.test');
    expect(await credentialRepo.existsForUser(user.id)).toBe(false);

    await dataSource.transaction((em) =>
      credentialRepo.createCredential(
        {
          userId: user.id,
          passwordHash: 'argon2-hash-with-at-least-32-characters-value',
          pepperVersion: 1,
        },
        em,
      ),
    );
    expect(await credentialRepo.existsForUser(user.id)).toBe(true);

    const saved = await oauthRepo.save({
      userId: user.id,
      provider: OAuthProvider.GOOGLE,
      providerSubject: 'google-sub-1',
      providerEmail: 'oauth-repo-1@example.test',
      lastLoginAt: null,
    });

    expect(
      await oauthRepo.findByProviderSubject(
        OAuthProvider.GOOGLE,
        'google-sub-1',
      ),
    ).toMatchObject({ id: saved.id, userId: user.id });
    expect(
      await oauthRepo.findByUserAndProvider(user.id, OAuthProvider.GOOGLE),
    ).toMatchObject({ id: saved.id });
    expect(await oauthRepo.findByUserId(user.id)).toHaveLength(1);
    expect(await oauthRepo.countForUser(user.id)).toBe(1);

    await dataSource.query(
      `UPDATE "user_oauth_accounts" SET "updated_at" = now() - interval '10 minutes' WHERE "id" = $1`,
      [saved.id],
    );
    const beforeTouch = await oauthRepo.findByUserAndProvider(
      user.id,
      OAuthProvider.GOOGLE,
    );

    await oauthRepo.touchLastLogin(saved.id, 'Updated.Google@Example.Test');
    const afterTouch = await oauthRepo.findByUserAndProvider(
      user.id,
      OAuthProvider.GOOGLE,
    );
    expect(afterTouch?.providerEmail).toBe('updated.google@example.test');
    expect(afterTouch?.lastLoginAt).toBeInstanceOf(Date);
    expect(afterTouch!.updatedAt.getTime()).toBeGreaterThan(
      beforeTouch!.updatedAt.getTime(),
    );

    expect(
      await oauthRepo.deleteByUserAndProvider(user.id, OAuthProvider.GOOGLE),
    ).toBe(true);
    expect(
      await oauthRepo.deleteByUserAndProvider(user.id, OAuthProvider.GOOGLE),
    ).toBe(false);
    expect(await oauthRepo.countForUser(user.id)).toBe(0);

    await oauthRepo.save({
      userId: user.id,
      provider: OAuthProvider.GOOGLE,
      providerSubject: 'google-sub-1b',
      providerEmail: 'oauth-repo-1@example.test',
      lastLoginAt: null,
    });
    await oauthRepo.deleteAllForUser(user.id);
    expect(await oauthRepo.countForUser(user.id)).toBe(0);
  });

  it('enforces unique constraints on (provider, provider_subject) and (user_id, provider)', async () => {
    const userA = await createUser('oauth-uq-a@example.test');
    const userB = await createUser('oauth-uq-b@example.test');

    await oauthRepo.save({
      userId: userA.id,
      provider: OAuthProvider.GOOGLE,
      providerSubject: 'shared-google-sub',
      providerEmail: 'oauth-uq-a@example.test',
      lastLoginAt: null,
    });

    // Duplicate (provider, provider_subject) across users fails with 23505
    let subjectError: unknown;
    try {
      await oauthRepo.save({
        userId: userB.id,
        provider: OAuthProvider.GOOGLE,
        providerSubject: 'shared-google-sub',
        providerEmail: 'oauth-uq-b@example.test',
        lastLoginAt: null,
      });
    } catch (err) {
      subjectError = err;
    }
    expect(subjectError).toBeInstanceOf(QueryFailedError);
    expect(
      (subjectError as QueryFailedError & { driverError?: { code?: string; constraint?: string } })
        .driverError,
    ).toMatchObject({
      code: '23505',
      constraint: 'user_oauth_accounts_provider_subject_uq',
    });

    // Duplicate (user_id, provider) for the same user fails with 23505
    let userProviderError: unknown;
    try {
      await oauthRepo.save({
        userId: userA.id,
        provider: OAuthProvider.GOOGLE,
        providerSubject: 'second-google-sub',
        providerEmail: 'oauth-uq-a@example.test',
        lastLoginAt: null,
      });
    } catch (err) {
      userProviderError = err;
    }
    expect(userProviderError).toBeInstanceOf(QueryFailedError);
    expect(
      (
        userProviderError as QueryFailedError & {
          driverError?: { code?: string; constraint?: string };
        }
      ).driverError,
    ).toMatchObject({
      code: '23505',
      constraint: 'user_oauth_accounts_user_provider_uq',
    });
  });
});
