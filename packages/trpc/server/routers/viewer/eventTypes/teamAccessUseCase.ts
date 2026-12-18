import type { PermissionCheckService } from "@calcom/features/pbac/services/permission-check.service";
import type { Membership, Team } from "@calcom/prisma/client";

type TeamMembershipWithTeam = Membership & {
  team: Team & {
    parent?: {
      id: number;
      name: string;
      slug: string | null;
      logoUrl: string | null;
      parentId: number | null;
      metadata: any;
    } | null;
  };
};

export class TeamAccessUseCase {
  constructor(private permissionCheckService: PermissionCheckService) {}

  async filterTeamsByEventTypeReadPermission(
    memberships: TeamMembershipWithTeam[],
    userId: number
  ): Promise<TeamMembershipWithTeam[]> {
    // Organization memberships are excluded from this logic
    const teamMemberships = memberships.filter((membership) => !membership.team.isOrganization);

    const readPermissions = await this.permissionCheckService.getTeamPermissions({
      userId,
      teamIds: teamMemberships.map((membership) => membership.team.id),
      permission: "eventType.read",
      fallbackRoles: ["ADMIN", "OWNER", "MEMBER"], // All roles can read event types by default
    });

    return teamMemberships.filter(
      (membership) => readPermissions.get(membership.team.id) === true
    );
  }
}
