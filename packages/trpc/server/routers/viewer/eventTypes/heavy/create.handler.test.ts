import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCheckPermission, mockCreate } = vi.hoisted(() => ({
  mockCheckPermission: vi.fn(),
  mockCreate: vi.fn(),
}));

vi.mock("@calcom/app-store/_utils/getDefaultLocations", () => ({
  getDefaultLocations: vi.fn().mockResolvedValue([]),
}));

vi.mock("@calcom/app-store/constants", () => ({
  DailyLocationType: "integrations:daily",
}));

vi.mock("@calcom/features/eventtypes/repositories/eventTypeRepository", () => ({
  EventTypeRepository: class {
    create = mockCreate;
  },
}));

vi.mock("@calcom/features/eventtypes/lib/hostEventBilling", () => ({
  HostEventPaymentRequiredError: class HostEventPaymentRequiredError extends Error {},
  createHostEventType: (
    _prisma: unknown,
    _userId: number,
    create: (transaction: unknown) => Promise<unknown>
  ) => create({}),
}));

vi.mock("@calcom/features/pbac/services/permission-check.service", () => ({
  PermissionCheckService: class {
    checkPermission = mockCheckPermission;
  },
}));

vi.mock("@calcom/prisma/client", () => ({
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {},
  },
}));

import { createHandler } from "./create.handler";

type HandlerArgs = Parameters<typeof createHandler>[0];

const baseUser = {
  id: 7,
  role: "USER",
  organizationId: null as number | null,
  organization: { isOrgAdmin: false },
  profile: { id: 1 },
  metadata: null,
  email: "host@example.com",
};

const baseInput = {
  title: "Team sync",
  slug: "team-sync",
  length: 30,
  hidden: false,
  teamId: 99 as number | null,
  schedulingType: "COLLECTIVE" as string | null,
  locations: [],
  metadata: {},
};

function buildArgs(overrides: { user?: Partial<typeof baseUser>; prisma?: unknown } = {}) {
  const prisma = overrides.prisma ?? {
    organizationSettings: { findUnique: vi.fn().mockResolvedValue(null) },
  };

  return {
    ctx: {
      user: { ...baseUser, ...overrides.user },
      prisma,
    },
    input: { ...baseInput },
  } as unknown as HandlerArgs;
}

describe("createHandler team and organization authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({ id: 123 });
  });

  it("denies creating an event type on a team the user does not belong to", async () => {
    mockCheckPermission.mockResolvedValue(false);

    await expect(createHandler(buildArgs())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("allows a team admin to create a team event type", async () => {
    mockCheckPermission.mockResolvedValue(true);

    await expect(createHandler(buildArgs())).resolves.toEqual({ eventType: { id: 123 } });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("denies organization event type creation when the organization locks event types", async () => {
    mockCheckPermission.mockResolvedValue(false);

    const args = buildArgs({
      user: { organizationId: 42, organization: { isOrgAdmin: true } },
      prisma: {
        organizationSettings: {
          findUnique: vi.fn().mockResolvedValue({ lockEventTypeCreationForUsers: true }),
        },
      },
    });
    args.input.teamId = null;
    args.input.schedulingType = null;

    await expect(createHandler(args)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("allows organization admins to create an event type when event types are locked", async () => {
    mockCheckPermission.mockResolvedValue(true);

    const args = buildArgs({
      user: { organizationId: 42, organization: { isOrgAdmin: true } },
      prisma: {
        organizationSettings: {
          findUnique: vi.fn().mockResolvedValue({ lockEventTypeCreationForUsers: true }),
        },
      },
    });
    args.input.teamId = null;
    args.input.schedulingType = null;

    await expect(createHandler(args)).resolves.toEqual({ eventType: { id: 123 } });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});
