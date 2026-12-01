import { Injectable } from '@nestjs/common';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
} from '@nestjs/throttler';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';

type ThrottleRequest = Request & { user?: AuthenticatedUser };

@Injectable()
export class UserAwareThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions()
    options: ConstructorParameters<typeof ThrottlerGuard>[0],
    @InjectThrottlerStorage()
    storageService: ConstructorParameters<typeof ThrottlerGuard>[1],
    reflector: Reflector,
  ) {
    super(options, storageService, reflector);
  }

  protected getTracker(req: ThrottleRequest): Promise<string> {
    if (req.user?.id) return Promise.resolve(`user:${req.user.id}`);
    // Anonymous callers must not be able to choose or reset their bucket.
    // Express resolves req.ip using the application's configured trusted proxy.
    return Promise.resolve(
      `ip:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`,
    );
  }
}
