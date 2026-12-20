import {
  Injectable,
  CanActivate,
  ExecutionContext,
  Inject,
  UnauthorizedException,
  InternalServerErrorException,
} from '@nestjs/common';

import type { Request } from 'express';

import { createHmac, timingSafeEqual } from 'crypto';

import type { ProfilerOptions } from '../common/profiler-options.interface';

@Injectable()
export class ProfilerAuthGuard implements CanActivate {
  constructor(
    @Inject('PROFILER_OPTIONS')
    private readonly options: ProfilerOptions,
  ) {}

  private extractToken(request: Request): string | null {
    const authorization = request.headers.authorization;

    if (authorization?.startsWith('Bearer ')) {
      return authorization.substring(7).trim();
    }

    const cookies = request.headers.cookie || '';

    const match = cookies.match(
      /(?:^|;\s*)__profiler_auth=([^;]+)/,
    );

    if (match) {
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return null;
      }
    }

    return null;
  }

  private validateToken(token: string): boolean {
    const auth = this.options?.auth;

    if (!auth?.username || !auth?.password) {
      return false;
    }

    try {
      const parts = token.split('.');

      if (parts.length !== 2) {
        return false;
      }

      const [payload, signature] = parts;

      const expectedSignature = createHmac(
        'sha256',
        auth.password,
      )
        .update(payload)
        .digest('hex');

      const received = Buffer.from(signature, 'hex');
      const expected = Buffer.from(expectedSignature, 'hex');

      if (
        received.length !== expected.length ||
        !timingSafeEqual(received, expected)
      ) {
        return false;
      }

      const decoded = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      );

      return (
        decoded.username === auth.username &&
        typeof decoded.expiresAt === 'number' &&
        decoded.expiresAt > Date.now()
      );
    } catch {
      return false;
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const auth = this.options?.auth;

    if (!auth?.username || !auth?.password) {
      throw new InternalServerErrorException(
        'Profiler authentication is not configured.',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();

    const token = this.extractToken(request);

    if (!token || !this.validateToken(token)) {
      throw new UnauthorizedException(
        'Invalid or missing authentication token.',
      );
    }

    return true;
  }
}
