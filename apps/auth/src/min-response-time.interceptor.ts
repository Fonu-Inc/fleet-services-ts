import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Optional, UseInterceptors, type CallHandler, type NestInterceptor } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { from, lastValueFrom, type Observable } from 'rxjs';

/** Holds every answer, success or error, until LOGIN_MIN_RESPONSE_MS after it started, so timing can't tell whether an account exists. */
@Injectable()
export class MinResponseTimeInterceptor implements NestInterceptor {
  private readonly floorMs: number;

  constructor(@Optional() @Inject(AppConfigService) config?: AppConfigService) {
    this.floorMs = config?.auth.loginMinResponseMs ?? 0;
  }

  intercept(_context: unknown, next: CallHandler): Observable<unknown> {
    const started = Date.now();
    return from(
      (async () => {
        try {
          return await lastValueFrom(next.handle());
        } finally {
          const left = this.floorMs - (Date.now() - started);
          if (left > 0) await sleep(left);
        }
      })(),
    );
  }
}

export const MinResponseTime = () => UseInterceptors(MinResponseTimeInterceptor);
