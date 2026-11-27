import { DataSource } from 'typeorm';
import { getDataSourceOptions } from '../src/infrastructure/database/data-source.js';
import { UserOAuthAccountEntity } from '../src/modules/iam/oauth/entities/user-oauth-account.entity.js';
import { UserSessionEntity } from '../src/modules/iam/sessions/entities/user-session.entity.js';
import { UserEntity } from '../src/modules/iam/users/entities/user.entity.js';
import { UserTotpCredentialEntity } from '../src/modules/iam/totp/entities/user-totp-credential.entity.js';
import { UserRecoveryCodeEntity } from '../src/modules/iam/totp/entities/user-recovery-code.entity.js';
import { UserTotpCredentialRepository } from '../src/modules/iam/totp/repositories/user-totp-credential.repository.js';
import { UserRecoveryCodeRepository } from '../src/modules/iam/totp/repositories/user-recovery-code.repository.js';

describe('TOTP and recovery code repositories (PostgreSQL)', () => {
  let dataSource: DataSource;
  let totpRepo: UserTotpCredentialRepository;
  let recoveryRepo: UserRecoveryCodeRepository;

  beforeAll(async () => {
    dataSource = new DataSource({
      ...getDataSourceOptions(process.env.DB_URL),
      entities: [
        UserEntity,
        UserSessionEntity,
        UserOAuthAccountEntity,
        UserTotpCredentialEntity,
        UserRecoveryCodeEntity,
      ],
      dropSchema: true,
    });
    await dataSource.initialize();
    await dataSource.runMigrations();

    totpRepo = new UserTotpCredentialRepository(
      dataSource.getRepository(UserTotpCredentialEntity),
    );
    recoveryRepo = new UserRecoveryCodeRepository(
      dataSource.getRepository(UserRecoveryCodeEntity),
    );
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  async function createUser(email: string): Promise<UserEntity> {
    return dataSource.getRepository(UserEntity).save({ email });
  }

  it('enforces monotonic last_used_step and bumps updated_at on every UPDATE', async () => {
    const user = await createUser('totp-step@example.com');
    const initialSecret = Buffer.alloc(44, 1);

    const inserted = await dataSource.transaction((em) =>
      totpRepo.insertForUser(
        {
          userId: user.id,
          encryptedSecret: initialSecret,
          keyVersion: 1,
          lastUsedStep: null,
        },
        em,
      ),
    );

    // Backdate updated_at so we observe the DB-side updated_at = now() bump reliably
    await dataSource.query(
      `UPDATE "user_totp_credentials"
       SET "updated_at" = now() - interval '10 minutes'
       WHERE "user_id" = $1`,
      [user.id],
    );
    const beforeStepUpdate = await totpRepo.findByUserId(user.id);
    expect(beforeStepUpdate).not.toBeNull();

    const firstAccepted = await dataSource.transaction((em) =>
      totpRepo.updateLastUsedStepIfNewer(user.id, 1000, null, em),
    );
    expect(firstAccepted).toBe(true);

    const afterStepUpdate = await totpRepo.findByUserId(user.id);
    expect(afterStepUpdate?.lastUsedStep).toBe('1000');
    expect(afterStepUpdate!.updatedAt.getTime()).toBeGreaterThan(
      beforeStepUpdate!.updatedAt.getTime(),
    );

    // Same or older step must be rejected
    expect(
      await dataSource.transaction((em) =>
        totpRepo.updateLastUsedStepIfNewer(user.id, 1000, null, em),
      ),
    ).toBe(false);
    expect(
      await dataSource.transaction((em) =>
        totpRepo.updateLastUsedStepIfNewer(user.id, 999, null, em),
      ),
    ).toBe(false);

    // Lazy re-encryption on a newer step updates ciphertext, key_version, and updated_at
    await dataSource.query(
      `UPDATE "user_totp_credentials"
       SET "updated_at" = now() - interval '5 minutes'
       WHERE "user_id" = $1`,
      [user.id],
    );
    const beforeReencrypt = await totpRepo.findByUserId(user.id);
    const reencryptedSecret = Buffer.alloc(44, 9);

    const secondAccepted = await dataSource.transaction((em) =>
      totpRepo.updateLastUsedStepIfNewer(
        user.id,
        1001,
        { encryptedSecret: reencryptedSecret, keyVersion: 2 },
        em,
      ),
    );
    expect(secondAccepted).toBe(true);

    const afterReencrypt = await totpRepo.findByUserId(user.id);
    expect(afterReencrypt?.id).toBe(inserted.id);
    expect(afterReencrypt?.lastUsedStep).toBe('1001');
    expect(afterReencrypt?.keyVersion).toBe(2);
    expect(afterReencrypt?.encryptedSecret.equals(reencryptedSecret)).toBe(true);
    expect(afterReencrypt!.updatedAt.getTime()).toBeGreaterThan(
      beforeReencrypt!.updatedAt.getTime(),
    );
    expect(await totpRepo.existsForUser(user.id)).toBe(true);

    await dataSource.transaction((em) => totpRepo.deleteForUser(user.id, em));
    expect(await totpRepo.existsForUser(user.id)).toBe(false);
  });

  it('supports atomic single-use recovery code consumption and replacement', async () => {
    const user = await createUser('totp-recovery@example.com');
    const hashA = Buffer.alloc(32, 10);
    const hashB = Buffer.alloc(32, 20);
    const hashLegacy = Buffer.alloc(32, 30);

    await dataSource.transaction((em) =>
      recoveryRepo.replaceForUser(
        user.id,
        [
          { codeHash: hashA, pepperVersion: 2 },
          { codeHash: hashB, pepperVersion: 2 },
        ],
        em,
      ),
    );
    expect(await recoveryRepo.countUnused(user.id)).toBe(2);

    // Consume hashA even when candidate hashes include other pepper versions
    const consumedFirst = await dataSource.transaction((em) =>
      recoveryRepo.consumeIfUnused(user.id, [hashLegacy, hashA], em),
    );
    expect(consumedFirst).toBe(true);
    expect(await recoveryRepo.countUnused(user.id)).toBe(1);

    // Reusing the same code fails atomically
    const replayed = await dataSource.transaction((em) =>
      recoveryRepo.consumeIfUnused(user.id, [hashA], em),
    );
    expect(replayed).toBe(false);

    // Replacing invalidates old codes and inserts new set
    const replacementHash = Buffer.alloc(32, 40);
    await dataSource.transaction((em) =>
      recoveryRepo.replaceForUser(
        user.id,
        [{ codeHash: replacementHash, pepperVersion: 2 }],
        em,
      ),
    );
    expect(await recoveryRepo.countUnused(user.id)).toBe(1);
    expect(
      await dataSource.transaction((em) =>
        recoveryRepo.consumeIfUnused(user.id, [hashB], em),
      ),
    ).toBe(false);
    expect(
      await dataSource.transaction((em) =>
        recoveryRepo.consumeIfUnused(user.id, [replacementHash], em),
      ),
    ).toBe(true);
    expect(await recoveryRepo.countUnused(user.id)).toBe(0);

    await dataSource.transaction((em) =>
      recoveryRepo.deleteForUser(user.id, em),
    );
  });
});
