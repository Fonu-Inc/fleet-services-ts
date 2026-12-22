import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Optional, UseInterceptors, type CallHandler, type NestInterceptor } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { from, lastValueFrom, type Observable } from 'rxjs';

/**
 * Releases every answer, success or error, on the next multiple of LOGIN_MIN_RESPONSE_MS after it started, so timing
 * can't tell whether an account exists, even when a slow database takes the work past the first multiple.
 */
@Injectable()
export class MinResponseTimeInterceptor implements NestInterceptor {
  private readonly stepMs: number;

  constructor(@Optional() @Inject(AppConfigService) config?: AppConfigService) {
    this.stepMs = config?.auth.loginMinResponseMs ?? 0;
  }

  intercept(_context: unknown, next: CallHandler): Observable<unknown> {
    const started = Date.now();
    return from(
      (async () => {
        try {
          return await lastValueFrom(next.handle());
        } finally {
          if (this.stepMs > 0) await sleep(this.stepMs - ((Date.now() - started) % this.stepMs));
        }
      })(),
    );
  }
}

export const MinResponseTime = () => UseInterceptors(MinResponseTimeInterceptor);
