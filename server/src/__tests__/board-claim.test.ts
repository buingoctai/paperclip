import { resolveExternalTestDatabaseUrl } from "./helpers/external-test-database.js";
import { DELIVERY_QUEUES } from "../services/delivery-work-notifications.js";
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  activityLog,
  agents,
  aiConnectionDefaults,
  aiProviderDefaults,
  authUsers,
  companies,
  companyMemberships,
  companySecretBindings,
  companySecrets,
  companySecretVersions,
  connectionGrantDelegations,
  connectionGrantMembers,
  connectionGrants,
  createDb,
  instanceUserRoles,
  principalPermissionGrants,
  secretAccessEvents,
  subscribeDatabaseWork,
  toolApplications,
  toolConnectionInstalls,
  toolConnections,
  userSecretDeclarations,
  userSecretDefinitions,
} from "@paperclipai/db";
import {
  claimBoardOwnership,
  getBoardClaimWarningUrl,
  initializeBoardClaimChallenge,
  inspectBoardClaimChallenge,
  repairClaimedLocalBoardAiOwnership,
} from "../board-claim.js";
import { aiConnectionService } from "../services/ai-connections.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";

const external = resolveExternalTestDatabaseUrl("PAPERCLIP_BOARD_CLAIM_TEST_DATABASE_URL");
const embeddedPostgresSupport = external ? { supported: true } : await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

describeEmbeddedPostgres("board claim", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let previousMasterKey: string | undefined;

  beforeAll(async () => {
    previousMasterKey = process.env.PAPERCLIP_SECRETS_MASTER_KEY;
    process.env.PAPERCLIP_SECRETS_MASTER_KEY = randomBytes(32).toString("hex");
    if (!external) tempDb = await startEmbeddedPostgresTestDatabase("paperclip-board-claim-");
    db = createDb(external ?? tempDb!.connectionString);
  }, 20_000);

  afterEach(async () => {
    await initializeBoardClaimChallenge(db, { deploymentMode: "local_trusted" });
    await db.delete(aiProviderDefaults);
    await db.delete(aiConnectionDefaults);
    await db.delete(connectionGrantMembers);
    await db.delete(connectionGrantDelegations);
    await db.delete(toolConnectionInstalls);
    await db.delete(connectionGrants);
    await db.delete(toolConnections);
    await db.delete(toolApplications);
    await db.delete(companySecretBindings);
    await db.delete(userSecretDeclarations);
    await db.delete(secretAccessEvents);
    await db.delete(companySecretVersions);
    await db.delete(companySecrets);
    await db.delete(userSecretDefinitions);
    await db.delete(activityLog);
    await db.delete(agents);
    await db.delete(principalPermissionGrants);
    await db.delete(companyMemberships);
    await db.delete(companies);
    await db.delete(instanceUserRoles);
    await db.delete(authUsers);
  });

  afterAll(async () => {
    await db?.$client.end({ timeout: 1 });
    await tempDb?.cleanup();
    if (previousMasterKey === undefined) {
      delete process.env.PAPERCLIP_SECRETS_MASTER_KEY;
    } else {
      process.env.PAPERCLIP_SECRETS_MASTER_KEY = previousMasterKey;
    }
  });

  it.each(["new", "suspended", "active"] as const)("claims a local-board-only instance with %s membership and wakes only restored authority", async prior => {
    const now = new Date();
    const userId = `claim-user-${randomUUID()}`;
    const company = await db
      .insert(companies)
      .values({
        name: "Board Claim Co",
        issuePrefix: `BC${randomUUID().slice(0, 6).toUpperCase()}`,
      })
      .returning()
      .then((rows) => rows[0]!);

    await db.insert(authUsers).values({
      id: userId,
      name: "Board Claim User",
      email: "board-claim@example.test",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(instanceUserRoles).values({
      userId: "local-board",
      role: "instance_admin",
    });

    if (prior !== "new") await db.insert(companyMemberships).values({
      companyId: company.id, principalType: "user", principalId: userId,
      status: prior, membershipRole: "owner",
    });
    await initializeBoardClaimChallenge(db, { deploymentMode: "authenticated" });
    const warningUrl = getBoardClaimWarningUrl("127.0.0.1", 3197);
    expect(warningUrl).toBeTruthy();

    const parsed = new URL(warningUrl!);
    const token = parsed.pathname.split("/").pop()!;
    const code = parsed.searchParams.get("code")!;

    expect(inspectBoardClaimChallenge(token, code)).toMatchObject({
      status: "available",
      requiresSignIn: true,
      claimedByUserId: null,
    });

    const events: string[] = [];
    const unsubscribe = subscribeDatabaseWork(db, DELIVERY_QUEUES.chatRunMilestones, event => events.push(event));
    try {
      await db.transaction(async tx => {
        await expect(claimBoardOwnership(tx as unknown as typeof db, { token, code, userId }))
          .resolves.toEqual({ status: "claimed", claimedByUserId: userId });
        expect(events).toEqual(prior === "active" ? [] : ["intent"]);
        // A nested claim must not publish a commit before its caller settles.
        const outside = await db.select().from(companyMemberships).where(eq(companyMemberships.companyId, company.id));
        expect(outside.map(row => row.status)).toEqual(prior === "new" ? [] : [prior]);
      });
      expect(events).toEqual(prior === "active" ? [] : ["intent", "settled"]);
    } finally { unsubscribe(); }

    await expect(
      db
        .select()
        .from(instanceUserRoles)
        .where(and(eq(instanceUserRoles.userId, "local-board"), eq(instanceUserRoles.role, "instance_admin"))),
    ).resolves.toHaveLength(0);
    await expect(
      db
        .select()
        .from(instanceUserRoles)
        .where(and(eq(instanceUserRoles.userId, userId), eq(instanceUserRoles.role, "instance_admin"))),
    ).resolves.toHaveLength(1);
    await expect(
      db
        .select()
        .from(companyMemberships)
        .where(
          and(
            eq(companyMemberships.companyId, company.id),
            eq(companyMemberships.principalType, "user"),
            eq(companyMemberships.principalId, userId),
          ),
        ),
    ).resolves.toMatchObject([
      {
        status: "active",
        membershipRole: "owner",
      },
    ]);
    expect(inspectBoardClaimChallenge(token, code)).toMatchObject({
      status: "claimed",
      claimedByUserId: userId,
    });
  });

  it("migrates local-board AI defaults, grants, connections, and user secrets on board claim so responsible_user selection succeeds", async () => {
    const now = new Date();
    const userId = `claim-user-${randomUUID()}`;
    const company = await db
      .insert(companies)
      .values({
        name: "AI Ownership Co",
        issuePrefix: `AI${randomUUID().slice(0, 6).toUpperCase()}`,
      })
      .returning()
      .then((rows) => rows[0]!);
    const agent = await db
      .insert(agents)
      .values({
        companyId: company.id,
        name: "Claude Agent",
        adapterType: "claude_local",
        adapterConfig: {},
        status: "active",
      })
      .returning()
      .then((rows) => rows[0]!);

    await db.insert(authUsers).values([
      {
        id: "local-board",
        name: "Local Board",
        email: "local-board@paperclip.local",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: userId,
        name: "Claimed Admin",
        email: "admin@example.test",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.insert(instanceUserRoles).values({
      userId: "local-board",
      role: "instance_admin",
    });
    // local-board initially had active membership while local_trusted was used, or no membership after VPS auth switch
    await db.insert(companyMemberships).values({
      companyId: company.id,
      principalType: "user",
      principalId: "local-board",
      status: "active",
      membershipRole: "owner",
    });

    const aiSvc = aiConnectionService(db);
    const saved = await aiSvc.save(
      company.id,
      "local-board",
      {
        provider: "anthropic",
        method: "subscription",
        name: "Claude Subscription",
        ownership: "personal",
        agentIds: [],
        allAgents: true,
      } as never,
      "sk-ant-oat01-local-board-token",
    );

    await db.insert(aiConnectionDefaults).values({
      companyId: company.id,
      userId: "local-board",
      provider: "anthropic",
      method: "subscription",
      grantId: saved.grantId,
    });
    await db.insert(connectionGrantMembers).values({
      companyId: company.id,
      grantId: saved.grantId,
      subjectType: "user",
      subjectId: "local-board",
    });

    // Simulate VPS switch to authenticated mode where local-board is no longer an active member
    await db
      .delete(companyMemberships)
      .where(
        and(
          eq(companyMemberships.companyId, company.id),
          eq(companyMemberships.principalId, "local-board"),
        ),
      );

    await initializeBoardClaimChallenge(db, { deploymentMode: "authenticated" });
    const warningUrl = getBoardClaimWarningUrl("127.0.0.1", 3197);
    const parsed = new URL(warningUrl!);
    const token = parsed.pathname.split("/").pop()!;
    const code = parsed.searchParams.get("code")!;

    const result = await claimBoardOwnership(db, { token, code, userId });
    expect(result).toEqual({ status: "claimed", claimedByUserId: userId });

    // Verify all AI ownership tables moved from local-board to userId
    await expect(
      db.select().from(aiProviderDefaults).where(eq(aiProviderDefaults.companyId, company.id)),
    ).resolves.toMatchObject([{ userId, provider: "anthropic", grantId: saved.grantId }]);

    await expect(
      db.select().from(aiConnectionDefaults).where(eq(aiConnectionDefaults.companyId, company.id)),
    ).resolves.toMatchObject([{ userId, provider: "anthropic", method: "subscription", grantId: saved.grantId }]);

    await expect(
      db.select().from(connectionGrants).where(eq(connectionGrants.id, saved.grantId)),
    ).resolves.toMatchObject([{ subjectUserId: userId, createdByUserId: userId }]);

    await expect(
      db.select().from(connectionGrantMembers).where(eq(connectionGrantMembers.grantId, saved.grantId)),
    ).resolves.toMatchObject([{ subjectType: "user", subjectId: userId }]);

    await expect(
      db.select().from(toolConnections).where(eq(toolConnections.id, saved.connectionId)),
    ).resolves.toMatchObject([{ createdByUserId: userId }]);

    await expect(
      db.select().from(companySecrets).where(eq(companySecrets.companyId, company.id)),
    ).resolves.toMatchObject([{ ownerUserId: userId, createdByUserId: userId, scope: "user" }]);

    // Verify responsible_user selection and credential decryption work end-to-end
    const selected = await aiSvc.select({
      companyId: company.id,
      userId,
      agentId: agent.id,
      adapterType: "claude_local",
      binding: { mode: "responsible_user", provider: "anthropic", method: "subscription" },
    });
    expect(selected.grant.id).toBe(saved.grantId);
    await expect(aiSvc.credential(selected)).resolves.toBe("sk-ant-oat01-local-board-token");
  });

  it("handles unique-index conflicts cleanly when the claiming user already has AI defaults, grants, and secrets", async () => {
    const now = new Date();
    const userId = `claim-user-${randomUUID()}`;
    const company = await db
      .insert(companies)
      .values({
        name: "AI Conflict Co",
        issuePrefix: `AC${randomUUID().slice(0, 6).toUpperCase()}`,
      })
      .returning()
      .then((rows) => rows[0]!);

    await db.insert(authUsers).values([
      {
        id: "local-board",
        name: "Local Board",
        email: "local-board@paperclip.local",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: userId,
        name: "Claimed Admin",
        email: "admin@example.test",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.insert(instanceUserRoles).values({
      userId: "local-board",
      role: "instance_admin",
    });
    await db.insert(companyMemberships).values([
      {
        companyId: company.id,
        principalType: "user",
        principalId: "local-board",
        status: "active",
        membershipRole: "owner",
      },
      {
        companyId: company.id,
        principalType: "user",
        principalId: userId,
        status: "active",
        membershipRole: "owner",
      },
    ]);

    const aiSvc = aiConnectionService(db);
    const localBoardConn = await aiSvc.save(
      company.id,
      "local-board",
      {
        provider: "anthropic",
        method: "subscription",
        name: "Local Board Claude",
        ownership: "personal",
        agentIds: [],
        allAgents: true,
      } as never,
      "sk-ant-oat01-old-local-board",
    );
    const userConn = await aiSvc.save(
      company.id,
      userId,
      {
        provider: "anthropic",
        method: "subscription",
        name: "User Claude",
        ownership: "personal",
        agentIds: [],
        allAgents: true,
      } as never,
      "sk-ant-oat01-user-existing",
    );

    // Also add legacy aiConnectionDefaults and duplicate grant on the same connectionId
    await db.insert(aiConnectionDefaults).values([
      {
        companyId: company.id,
        userId: "local-board",
        provider: "anthropic",
        method: "subscription",
        grantId: localBoardConn.grantId,
      },
      {
        companyId: company.id,
        userId,
        provider: "anthropic",
        method: "subscription",
        grantId: userConn.grantId,
      },
    ]);

    // Add a colliding secret for userId on localBoardConn's userSecretDefinitionId
    const [lbSecret] = await db
      .select()
      .from(companySecrets)
      .where(and(eq(companySecrets.companyId, company.id), eq(companySecrets.ownerUserId, "local-board")));
    expect(lbSecret?.userSecretDefinitionId).toBeTruthy();

    await db.insert(companySecrets).values({
      companyId: company.id,
      scope: "user",
      ownerUserId: userId,
      userSecretDefinitionId: lbSecret!.userSecretDefinitionId!,
      key: `collision-${randomUUID()}`,
      name: "User Existing Secret for Same Def",
      createdByUserId: userId,
    });

    // Add a colliding grant on localBoardConn.connectionId for userId
    await db.insert(connectionGrants).values({
      companyId: company.id,
      connectionId: localBoardConn.connectionId,
      kind: "user",
      subjectUserId: userId,
      createdByUserId: userId,
    });

    await initializeBoardClaimChallenge(db, { deploymentMode: "authenticated" });
    const warningUrl = getBoardClaimWarningUrl("127.0.0.1", 3197);
    const parsed = new URL(warningUrl!);
    const token = parsed.pathname.split("/").pop()!;
    const code = parsed.searchParams.get("code")!;

    await expect(claimBoardOwnership(db, { token, code, userId })).resolves.toEqual({
      status: "claimed",
      claimedByUserId: userId,
    });

    // User's existing provider default & legacy default remain preserved; local-board rows removed
    await expect(
      db.select().from(aiProviderDefaults).where(eq(aiProviderDefaults.companyId, company.id)),
    ).resolves.toMatchObject([{ userId, provider: "anthropic", grantId: userConn.grantId }]);

    await expect(
      db.select().from(aiConnectionDefaults).where(eq(aiConnectionDefaults.companyId, company.id)),
    ).resolves.toMatchObject([{ userId, provider: "anthropic", method: "subscription", grantId: userConn.grantId }]);
  });

  it("idempotently repairs an already-claimed database on startup and no-ops when local-board is still admin or multiple admins exist", async () => {
    const now = new Date();
    const userId = `claimed-admin-${randomUUID()}`;
    const company = await db
      .insert(companies)
      .values({
        name: "VPS Repair Co",
        issuePrefix: `VR${randomUUID().slice(0, 6).toUpperCase()}`,
      })
      .returning()
      .then((rows) => rows[0]!);
    const agent = await db
      .insert(agents)
      .values({
        companyId: company.id,
        name: "Claude Agent",
        adapterType: "claude_local",
        adapterConfig: {},
        status: "active",
      })
      .returning()
      .then((rows) => rows[0]!);

    await db.insert(authUsers).values([
      {
        id: "local-board",
        name: "Local Board",
        email: "local-board@paperclip.local",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: userId,
        name: "VPS Owner",
        email: "vps@example.test",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.insert(companyMemberships).values([
      {
        companyId: company.id,
        principalType: "user",
        principalId: "local-board",
        status: "active",
        membershipRole: "owner",
      },
      {
        companyId: company.id,
        principalType: "user",
        principalId: userId,
        status: "active",
        membershipRole: "owner",
      },
    ]);

    const aiSvc = aiConnectionService(db);
    const saved = await aiSvc.save(
      company.id,
      "local-board",
      {
        provider: "anthropic",
        method: "subscription",
        name: "Claude Subscription",
        ownership: "personal",
        agentIds: [],
        allAgents: true,
      } as never,
      "sk-ant-oat01-vps-token",
    );

    // 1. When local-board is still instance_admin, repair must be a safe no-op
    await db.insert(instanceUserRoles).values({ userId: "local-board", role: "instance_admin" });
    await expect(repairClaimedLocalBoardAiOwnership(db)).resolves.toMatchObject({ repaired: false });

    // 2. When local-board is removed and two instance_admins exist, repair must be a safe no-op
    const otherAdminId = `other-admin-${randomUUID()}`;
    await db.insert(authUsers).values({
      id: otherAdminId,
      name: "Second Admin",
      email: "second@example.test",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .delete(instanceUserRoles)
      .where(eq(instanceUserRoles.userId, "local-board"));
    await db.insert(instanceUserRoles).values([
      { userId, role: "instance_admin" },
      { userId: otherAdminId, role: "instance_admin" },
    ]);
    await expect(repairClaimedLocalBoardAiOwnership(db)).resolves.toMatchObject({ repaired: false });

    // 3. When local-board is removed and exactly one instance_admin exists, repair heals ownership
    await db
      .delete(instanceUserRoles)
      .where(eq(instanceUserRoles.userId, otherAdminId));
    // Also remove local-board membership just like a real VPS deployment
    await db
      .delete(companyMemberships)
      .where(and(eq(companyMemberships.companyId, company.id), eq(companyMemberships.principalId, "local-board")));

    await expect(repairClaimedLocalBoardAiOwnership(db)).resolves.toMatchObject({
      repaired: true,
      targetUserId: userId,
    });

    // Second run is idempotent
    await expect(repairClaimedLocalBoardAiOwnership(db)).resolves.toMatchObject({ repaired: false });

    // Responsible-user selection and credential resolution now succeed for the claimed admin
    const selected = await aiSvc.select({
      companyId: company.id,
      userId,
      agentId: agent.id,
      adapterType: "claude_local",
      binding: { mode: "responsible_user", provider: "anthropic", method: "subscription" },
    });
    expect(selected.grant.id).toBe(saved.grantId);
    await expect(aiSvc.credential(selected)).resolves.toBe("sk-ant-oat01-vps-token");
  });
});
