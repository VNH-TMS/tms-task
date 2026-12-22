import {
  BadGatewayException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

export interface GroupInfoSummary {
  id: string;
  ownerId: string;
  myRole?: string;
}

/**
 * Verifies group membership and ownership against tms-group (AUTH-03 / AUTH-04).
 */
@Injectable()
export class GroupAccessService {
  private readonly logger = new Logger(GroupAccessService.name);
  private readonly groupServiceUrl: string;
  private readonly internalSecret: string;

  constructor() {
    this.groupServiceUrl =
      process.env.GROUP_SERVICE_URL || 'http://tms-group:3020';
    this.internalSecret = process.env.INTERNAL_SECRET || '';
  }

  async assertGroupMember(
    userId: string,
    groupId: string,
  ): Promise<GroupInfoSummary> {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    if (!groupId) {
      throw new ForbiddenException('Missing group association');
    }

    let res: Response;
    try {
      res = await fetch(
        `${this.groupServiceUrl}/groups/${encodeURIComponent(groupId)}`,
        {
          method: 'GET',
          headers: {
            'x-user-id': userId,
            ...(this.internalSecret
              ? { 'x-internal-secret': this.internalSecret }
              : {}),
          },
          signal: AbortSignal.timeout(5000),
        },
      );
    } catch (err) {
      this.logger.error(
        `Group service unreachable while verifying group=${groupId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new BadGatewayException('Cannot verify group membership');
    }

    if (res.status === 404) {
      throw new NotFoundException('Group not found');
    }
    if (res.status === 401 || res.status === 403) {
      throw new ForbiddenException('You are not a member of this group');
    }
    if (!res.ok) {
      this.logger.warn(
        `Unexpected status ${res.status} from tms-group for group=${groupId}`,
      );
      throw new BadGatewayException('Group membership verification failed');
    }

    const data = (await res.json()) as GroupInfoSummary;
    return data;
  }

  async assertGroupOwner(
    userId: string,
    groupId: string,
  ): Promise<GroupInfoSummary> {
    const group = await this.assertGroupMember(userId, groupId);
    if (group.ownerId !== userId && group.myRole !== 'owner') {
      throw new ForbiddenException(
        'Only the group owner can perform this action',
      );
    }
    return group;
  }
}
