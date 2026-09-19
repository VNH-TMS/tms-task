import { Injectable, Logger } from '@nestjs/common';

/**
 * KeycloakService - Minimal Keycloak admin client for tms-task
 * Uses a dedicated service account (tms-task-service) with query-users permission only.
 */
@Injectable()
export class KeycloakService {
  private readonly logger = new Logger(KeycloakService.name);

  private readonly keycloakUrl: string;
  private readonly realm: string;
  private readonly clientId: string;
  private readonly clientSecret: string;

  // Token cache
  private cachedToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor() {
    this.keycloakUrl = process.env.KEYCLOAK_INTERNAL_URL || process.env.KEYCLOAK_URL || 'http://keycloak:8080/auth';
    this.realm = process.env.KEYCLOAK_REALM || 'tms';
    this.clientId = process.env.KEYCLOAK_TASK_CLIENT_ID || 'tms-task-service';
    this.clientSecret = process.env.KEYCLOAK_TASK_CLIENT_SECRET || '';

    if (!this.clientSecret || this.clientSecret === 'REPLACE_WITH_REAL_SECRET') {
      this.logger.warn('KEYCLOAK_TASK_CLIENT_SECRET not configured — username lookup will fail');
    }
  }

  /**
   * Get service account access token (cached for efficiency)
   */
  private async getServiceAccountToken(): Promise<string | null> {
    if (!this.clientSecret || this.clientSecret === 'REPLACE_WITH_REAL_SECRET') {
      return null;
    }

    // Return cached token if still valid (30s buffer)
    if (this.cachedToken && Date.now() < this.tokenExpiresAt - 30_000) {
      return this.cachedToken;
    }

    const tokenUrl = `${this.keycloakUrl}/realms/${this.realm}/protocol/openid-connect/token`;

    try {
      const res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.clientId,
          client_secret: this.clientSecret,
        }),
      });

      if (!res.ok) {
        this.logger.error(`Keycloak token request failed: ${res.status}`);
        return null;
      }

      const data = await res.json();
      this.cachedToken = data.access_token;
      this.tokenExpiresAt = Date.now() + (data.expires_in || 300) * 1000;

      return this.cachedToken;
    } catch (err) {
      this.logger.error('Keycloak token request error', err);
      return null;
    }
  }

  /**
   * Lookup user by exact username
   * Returns { id: string, username: string, firstName?: string, lastName?: string } or null
   */
  async getUserByUsername(username: string): Promise<{
    id: string;
    username: string;
    firstName?: string;
    lastName?: string;
  } | null> {
    if (!username) return null;

    const token = await this.getServiceAccountToken();
    if (!token) {
      this.logger.warn('No service account token — cannot lookup user');
      return null;
    }

    const url = `${this.keycloakUrl}/admin/realms/${this.realm}/users?username=${encodeURIComponent(username)}&exact=true`;

    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        this.logger.error(`Keycloak user lookup failed: ${res.status} for username=${username}`);
        return null;
      }

      const users = await res.json();

      if (!Array.isArray(users) || users.length === 0) {
        this.logger.debug(`User not found in Keycloak: ${username}`);
        return null;
      }

      // Return first match (exact=true ensures single result)
      const user = users[0];
      return {
        id: user.id,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
      };
    } catch (err) {
      this.logger.error(`Keycloak user lookup error for ${username}`, err);
      return null;
    }
  }

  /**
   * Batch lookup users by usernames (up to 50 at once)
   * Returns a map of username -> user info
   */
  async getUsersByUsernames(usernames: string[]): Promise<Record<string, {
    id: string;
    username: string;
    firstName?: string;
    lastName?: string;
  }>> {
    if (!usernames || usernames.length === 0) return {};

    const result: Record<string, any> = {};

    // Keycloak admin API doesn't support batch lookup — call one by one
    // For better performance, could use Promise.all with rate limiting
    const uniqueUsernames = [...new Set(usernames.filter(Boolean))];

    await Promise.all(
      uniqueUsernames.map(async (username) => {
        const user = await this.getUserByUsername(username);
        if (user) {
          result[username.toLowerCase()] = user;
        }
      }),
    );

    return result;
  }
}
