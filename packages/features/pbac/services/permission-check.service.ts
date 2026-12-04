import type { PrismaClient } from "@calcom/prisma";
import defaultPrisma from "@calcom/prisma";
import { MembershipRole } from "@calcom/prisma/enums";

export type PermissionCheckArgs = {
  userId: number;
  teamId: number | null | undefined;
  permission: string;
  fallbackRoles?: MembershipRole[];
};

export type TeamIdsWithPermissionArgs = {
  userId: number;
  permission: string;
  fallbackRoles?: MembershipRole[];
  orgId?: number | null;
};

export type TeamPermissionsArgs = {
  userId: number;
  teamIds: (number | null | undefined)[];
  permission: string;
  fallbackRoles?: MembershipRole[];
};

const ORGANIZATION_ADMIN_ROLES: MembershipRole[] = [MembershipRole.OWNER, MembershipRole.ADMIN];

/**
 * Resolves team and organization permissions against real membership rows.
 *
 * Custom PBAC roles are not configured in this deployment, so every check falls
 * back to the membership role (`fallbackRoles`). Organization owners and admins
 * inherit the same permission on teams that belong to their organization.
 */
export class PermissionCheckService {
  constructor(private readonly prismaClient?: PrismaClient) {}

  private get prisma(): PrismaClient {
    return this.prismaClient ?? defaultPrisma;
  }

  async checkPermission({
    userId,
    teamId,
    permission,
    fallbackRoles = [],
  }: PermissionCheckArgs): Promise<boolean> {
    if (!teamId) return false;

    const permissions = await this.getTeamPermissions({
      userId,
      teamIds: [teamId],
      permission,
      fallbackRoles,
    });

    return permissions.get(teamId) === true;
  }

  /**
   * Resolves the same decision as `checkPermission` for many teams at once, so
   * list pages do not issue one or two queries per team.
   */
  async getTeamPermissions({
    userId,
    teamIds,
    fallbackRoles = [],
  }: TeamPermissionsArgs): Promise<Map<number, boolean>> {
    const requestedTeamIds = Array.from(
      new Set(teamIds.filter((teamId): teamId is number => typeof teamId === "number"))
    );
    const permissions = new Map<number, boolean>();
    if (requestedTeamIds.length === 0) return permissions;

    const memberships = await this.prisma.membership.findMany({
      where: { userId, teamId: { in: requestedTeamIds }, accepted: true },
      select: { teamId: true, role: true },
    });
    const membershipRoles = new Map(memberships.map((membership) => [membership.teamId, membership.role]));

    for (const teamId of requestedTeamIds) {
      const role = membershipRoles.get(teamId);
      permissions.set(teamId, role !== undefined && this.matchesFallbackRole(role, fallbackRoles));
    }

    const deniedTeamIds = requestedTeamIds.filter((teamId) => !permissions.get(teamId));
    if (deniedTeamIds.length === 0) return permissions;

    const teams = await this.prisma.team.findMany({
      where: { id: { in: deniedTeamIds } },
      select: { id: true, parentId: true },
    });
    const parentIds = Array.from(
      new Set(teams.map((team) => team.parentId).filter((parentId): parentId is number => typeof parentId === "number"))
    );
    if (parentIds.length === 0) return permissions;

    const organizationMemberships = await this.prisma.membership.findMany({
      where: { userId, teamId: { in: parentIds }, accepted: true },
      select: { teamId: true, role: true },
    });
    const administeredOrganizationIds = new Set(
      organizationMemberships
        .filter((membership) => ORGANIZATION_ADMIN_ROLES.includes(membership.role))
        .map((membership) => membership.teamId)
    );

    for (const team of teams) {
      if (team.parentId && administeredOrganizationIds.has(team.parentId)) {
        permissions.set(team.id, true);
      }
    }

    return permissions;
  }

  async getTeamIdsWithPermission({
    userId,
    fallbackRoles = [],
    orgId,
  }: TeamIdsWithPermissionArgs): Promise<number[]> {
    const roles = fallbackRoles.length > 0 ? fallbackRoles : ORGANIZATION_ADMIN_ROLES;

    const memberships = await this.prisma.membership.findMany({
      where: { userId, accepted: true, role: { in: roles } },
      select: { teamId: true, team: { select: { isOrganization: true } } },
    });

    const teamIds = memberships
      .filter((membership) => !membership.team.isOrganization)
      .map((membership) => membership.teamId);

    const organizationIds = memberships
      .filter(
        (membership) =>
          membership.team.isOrganization && (orgId ? membership.teamId === orgId : true)
      )
      .map((membership) => membership.teamId);

    if (organizationIds.length === 0) return teamIds;

    const organizationTeams = await this.prisma.team.findMany({
      where: { parentId: { in: organizationIds } },
      select: { id: true },
    });

    return Array.from(new Set([...teamIds, ...organizationTeams.map((team) => team.id)]));
  }

  private matchesFallbackRole(role: MembershipRole, fallbackRoles: MembershipRole[]): boolean {
    // An empty fallback list means the caller only requires team membership.
    return fallbackRoles.length === 0 || fallbackRoles.includes(role);
  }
}
