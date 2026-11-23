import { EnvConfig } from '@config/env.schema.js';
import {
  Injectable,
  InternalServerErrorException,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
 

interface QueuedTask {
  run: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

@Injectable()
export class Argon2Service implements OnModuleDestroy {
  private readonly options: argon2.HashOptions & { raw?: false };
  private readonly maxConcurrency: number;
  private readonly queueTimeoutMs: number;

  private activeCount = 0;
  private readonly waitQueue: QueuedTask[] = [];

  constructor(config: ConfigService<EnvConfig, true>) {
    this.options = {
      type: argon2.argon2id,
      memoryCost: config.get('ARGON2_MEMORY_KIB', { infer: true }),
      timeCost: config.get('ARGON2_TIME_COST', { infer: true }),
      parallelism: config.get('ARGON2_PARALLELISM', { infer: true }),
    };

    this.maxConcurrency = config.get('ARGON2_MAX_CONCURRENCY', { infer: true });
    this.queueTimeoutMs = config.get('ARGON2_QUEUE_TIMEOUT_MS', { infer: true });
  }

  /**
   * تشفير القيمة بعد مرورها من طابور الحماية (Concurrency Gate)
   */
  async hash(preHashedValue: string): Promise<string> {
    return this.executeInQueue(async () => {
      try {
        return await argon2.hash(preHashedValue, this.options);
      } catch {
        throw new InternalServerErrorException('Argon2 hashing failed');
      }
    });
  }

  /**
   * التحقق من مطابقة القيمة للـ Hash المخزن داخل طابور الحماية
   */
  async verify(storedHash: string, preHashedValue: string): Promise<boolean> {
    return this.executeInQueue(async () => {
      try {
        return await argon2.verify(storedHash, preHashedValue);
      } catch {
        // في حال كان الـ Hash تالفاً، نعيد false بدلاً من كسر العملية
        return false;
      }
    });
  }

  /**
   * يفحص ما إذا كان الـ Hash المخزن قد تم إنشاؤه بإعدادات (memory/time/parallelism)
   * أقل أو مختلفة عن الإعدادات الحالية في ملف البيئة (.env)
   */
  needsRehash(storedHash: string): boolean {
    try {
      return argon2.needsRehash(storedHash, this.options);
    } catch {
      return true;
    }
  }

  /**
   * إدارة طابور التزامن (Semaphore Queue with Timeout)
   */
  private async executeInQueue<T>(task: () => Promise<T>): Promise<T> {
    await this.acquireSlot();
    try {
      return await task();
    } finally {
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    if (this.activeCount < this.maxConcurrency) {
      this.activeCount++;
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waitQueue.findIndex((item) => item.timer === timer);
        if (index !== -1) {
          this.waitQueue.splice(index, 1);
        }
        reject(
          new ServiceUnavailableException(
            'Server is busy processing security requests, please try again shortly.',
          ),
        );
      }, this.queueTimeoutMs);

      // لا نمنع إغلاق Node.js بسبب مؤقت الانتظار
      timer.unref?.();

      this.waitQueue.push({
        timer,
        reject,
        run: () => {
          clearTimeout(timer);
          this.activeCount++;
          resolve();
        },
      });
    });
  }

  private releaseSlot(): void {
    this.activeCount--;
    const next = this.waitQueue.shift();
    if (next) {
      next.run();
    }
  }

  /**
   * تنظيف الطابور عند إغلاق التطبيق (Graceful Shutdown)
   */
  onModuleDestroy(): void {
    while (this.waitQueue.length > 0) {
      const item = this.waitQueue.shift()!;
      clearTimeout(item.timer);
      item.reject(new ServiceUnavailableException('Server is shutting down'));
    }
  }
}