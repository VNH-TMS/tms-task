import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const ALLOWED_AZP = new Set(['tms-client', 'tms-admin']);

@Injectable()
export class InternalSecretGuard implements CanActivate {
  private readonly logger = new Logger(InternalSecretGuard.name);
  private cachedJwksUrl: string | null = null;
  private cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  private getJwks(jwksUrl: string): ReturnType<typeof createRemoteJWKSet> {
    if (!this.cachedJwks || this.cachedJwksUrl !== jwksUrl) {
      this.cachedJwksUrl = jwksUrl;
      this.cachedJwks = createRemoteJWKSet(new URL(jwksUrl));
    }
    return this.cachedJwks;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    try {
      const request = context.switchToHttp().getRequest<{
        method?: string;
        url?: string;
        headers: Record<string, string | string[] | undefined>;
      }>();
      if (/^\/(health|healthz|api\/health)(\/|\?|$)/i.test(request.url || '')) return true;

      const authorization = request.headers.authorization;
      const bearer = Array.isArray(authorization) ? authorization[0] : authorization;
      const issuer = process.env.KEYCLOAK_ISSUER;
      const jwksUrl = process.env.KEYCLOAK_JWKS_URL;
      if (bearer?.startsWith('Bearer ') && issuer && jwksUrl) {
        try {
          const jwks = this.getJwks(jwksUrl);
          const { payload } = await jwtVerify(bearer.slice(7), jwks, {
            issuer,
            algorithms: ['RS256'],
          });
          if (
            typeof payload.azp === 'string' &&
            ALLOWED_AZP.has(payload.azp) &&
            typeof payload.sub === 'string'
          ) {
            request.headers['x-user-id'] = payload.sub;
            return true;
          }
        } catch {
          // Fall through to x-internal-secret check
        }
      }

      const suppliedHeader = request.headers['x-internal-secret'];
      const supplied = Array.isArray(suppliedHeader) ? suppliedHeader[0] || '' : suppliedHeader || '';
      if (this.isValid(supplied, process.env.INTERNAL_SECRET || '')) return true;

      const safePath = (request.url || '').split('?')[0];
      this.logger.warn(
        `Blocked/logged unauthenticated request ${request.method || 'HTTP'} ${safePath}: missing valid JWT or x-internal-secret`,
      );
      return (process.env.AUTH_GUARD_MODE || 'log').toLowerCase() !== 'enforce';
    } catch (error) {
      this.logger.warn(`Auth guard error: ${error instanceof Error ? error.message : String(error)}`);
      return (process.env.AUTH_GUARD_MODE || 'log').toLowerCase() !== 'enforce';
    }
  }

  private isValid(supplied: string, expected: string): boolean {
    if (!supplied || !expected) return false;
    const suppliedBytes = Buffer.from(supplied);
    const expectedBytes = Buffer.from(expected);
    return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
  }
}
