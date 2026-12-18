import type { PrismaClient } from "@calcom/prisma";
import { MembershipRole } from "@calcom/prisma/enums";
import { describe, expect, it } from "vitest";
import { PermissionCheckService } from "./permission-check.service";

const USER_ID = 7;

type MembershipRow = { teamId: number; role: MembershipRole; accepted: boolean };
type TeamRow = { id: number; parentId: number | null };

type Where = {
  accepted?: boolean;
  role?: { in?: string[] };
  teamId?: { in?: number[] };
  id?: { in?: number[] };
};

function createFakePrisma({
  memberships = [],
  teams = [],
}: {
  memberships?: MembershipRow[];
  teams?: TeamRow[];
} = {}) {
  return {
    membership: {
      findMany: async ({ where }: { where?: Where }) =>
        memberships.filter(
          (membership) =>
            (where?.accepted === undefined || membership.accepted === where.accepted) &&
            (where?.role?.in ? where.role.in.includes(membership.role) : true) &&
            (where?.teamId?.in ? where.teamId.in.includes(membership.teamId) : true)
        ),
      findUnique: async () => null,
    },
    team: {
      findMany: async ({ where }: { where?: Where }) =>
        teams.filter((team) => (where?.id?.in ? where.id.in.includes(team.id) : true)),
      findUnique: async () => null,
    },
  } as unknown as PrismaClient;
}

const adminFallbacks = [MembershipRole.ADMIN, MembershipRole.OWNER];

describe("PermissionCheckService", () => {
  it("grants a direct membership with an allowed role", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({ memberships: [{ teamId: 10, role: MembershipRole.ADMIN, accepted: true }] })
    );

    await expect(
      service.checkPermission({
        userId: USER_ID,
        teamId: 10,
        permission: "eventType.create",
        fallbackRoles: adminFallbacks,
      })
    ).resolves.toBe(true);
  });

  it("denies a member whose role is not allowed", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({ memberships: [{ teamId: 10, role: MembershipRole.MEMBER, accepted: true }] })
    );

    await expect(
      service.checkPermission({
        userId: USER_ID,
        teamId: 10,
        permission: "eventType.create",
        fallbackRoles: adminFallbacks,
      })
    ).resolves.toBe(false);
  });

  it("treats an empty fallback role list as membership only", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({ memberships: [{ teamId: 10, role: MembershipRole.MEMBER, accepted: true }] })
    );

    await expect(
      service.checkPermission({ userId: USER_ID, teamId: 10, permission: "eventType.read" })
    ).resolves.toBe(true);
  });

  it("inherits the permission from an organization the user administers", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({
        memberships: [{ teamId: 50, role: MembershipRole.OWNER, accepted: true }],
        teams: [{ id: 10, parentId: 50 }],
      })
    );

    await expect(
      service.checkPermission({
        userId: USER_ID,
        teamId: 10,
        permission: "eventType.create",
        fallbackRoles: adminFallbacks,
      })
    ).resolves.toBe(true);
  });

  it("does not inherit from an organization where the user is only a member", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({
        memberships: [{ teamId: 50, role: MembershipRole.MEMBER, accepted: true }],
        teams: [{ id: 10, parentId: 50 }],
      })
    );

    await expect(
      service.checkPermission({
        userId: USER_ID,
        teamId: 10,
        permission: "eventType.create",
        fallbackRoles: adminFallbacks,
      })
    ).resolves.toBe(false);
  });

  it("denies an invitation that was never accepted", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({
        memberships: [{ teamId: 10, role: MembershipRole.OWNER, accepted: false }],
        teams: [{ id: 10, parentId: null }],
      })
    );

    await expect(
      service.checkPermission({
        userId: USER_ID,
        teamId: 10,
        permission: "eventType.create",
        fallbackRoles: adminFallbacks,
      })
    ).resolves.toBe(false);
  });

  it("denies a team with no membership and no parent organization", async () => {
    const service = new PermissionCheckService(createFakePrisma({ teams: [{ id: 10, parentId: null }] }));

    await expect(
      service.checkPermission({
        userId: USER_ID,
        teamId: 10,
        permission: "eventType.create",
        fallbackRoles: adminFallbacks,
      })
    ).resolves.toBe(false);
  });

  it("denies a missing or null team id without touching the database", async () => {
    const prisma = createFakePrisma();
    const service = new PermissionCheckService(prisma);

    await expect(
      service.checkPermission({ userId: USER_ID, teamId: null, permission: "eventType.create" })
    ).resolves.toBe(false);
    await expect(
      service.checkPermission({ userId: USER_ID, teamId: undefined, permission: "eventType.create" })
    ).resolves.toBe(false);
  });

  it("returns the same decision in a batch as one team at a time", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({
        memberships: [
          { teamId: 10, role: MembershipRole.ADMIN, accepted: true },
          { teamId: 11, role: MembershipRole.MEMBER, accepted: true },
          { teamId: 50, role: MembershipRole.OWNER, accepted: true },
          { teamId: 40, role: MembershipRole.OWNER, accepted: false },
        ],
        teams: [
          { id: 10, parentId: null },
          { id: 11, parentId: null },
          { id: 20, parentId: 50 },
          { id: 21, parentId: 50 },
          { id: 30, parentId: null },
          { id: 40, parentId: null },
        ],
      })
    );

    const teamIds = [10, 11, 20, 21, 30, 40, 99];
    const batch = await service.getTeamPermissions({
      userId: USER_ID,
      teamIds,
      permission: "eventType.update",
      fallbackRoles: adminFallbacks,
    });

    expect([...batch.entries()].sort(([a], [b]) => a - b)).toEqual([
      [10, true],
      [11, false],
      [20, true],
      // 21 has no accepted membership of its own, but sits under an org the user owns.
      [21, true],
      [30, false],
      [40, false],
      [99, false],
    ]);

    for (const teamId of teamIds) {
      await expect(
        service.checkPermission({
          userId: USER_ID,
          teamId,
          permission: "eventType.update",
          fallbackRoles: adminFallbacks,
        })
      ).resolves.toBe(batch.get(teamId));
    }
  });

  it("ignores null and undefined ids in a batch", async () => {
    const service = new PermissionCheckService(
      createFakePrisma({ memberships: [{ teamId: 10, role: MembershipRole.OWNER, accepted: true }] })
    );

    const permissions = await service.getTeamPermissions({
      userId: USER_ID,
      teamIds: [null, undefined, 10],
      permission: "eventType.delete",
      fallbackRoles: adminFallbacks,
    });

    expect([...permissions.keys()]).toEqual([10]);

    const empty = await service.getTeamPermissions({
      userId: USER_ID,
      teamIds: [],
      permission: "eventType.delete",
      fallbackRoles: adminFallbacks,
    });
    expect(empty.size).toBe(0);
  });
});
