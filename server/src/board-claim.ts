import { notifyMuseContactVerification } from "./modules/external-agents/index.js";
import { randomBytes } from "node:crypto";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import {
  aiConnectionDefaults,
  aiProviderDefaults,
  companies,
  companyMemberships,
  companySecrets,
  connectionGrantDelegations,
  connectionGrantMembers,
  connectionGrants,
  instanceUserRoles,
  projects,
  toolApplications,
  toolConnectionInstalls,
  toolConnections,
  userSecretDefinitions,
} from "@paperclipai/db";
import type { DeploymentMode } from "@paperclipai/shared";
import { ensureHumanRoleDefaultGrants } from "./services/principal-access-compatibility.js";
import { notifyChatCompanyAuthorityChange } from "./services/chat-run-milestone-notifications.js";

const LOCAL_BOARD_USER_ID = "local-board";
const CLAIM_TTL_MS = 1000 * 60 * 60 * 24;

type ChallengeStatus = "available" | "claimed" | "expired" | "invalid";

type ClaimChallenge = {
  token: string;
  code: string;
  createdAt: Date;
  expiresAt: Date;
  claimedAt: Date | null;
  claimedByUserId: string | null;
};

type DbExecutor = Pick<Db, "select" | "insert" | "update" | "delete">;

let activeChallenge: ClaimChallenge | null = null;

async function migrateLocalBoardAiOwnershipTx(
  tx: DbExecutor,
  targetUserId: string,
): Promise<{ changed: number }> {
  if (!targetUserId || targetUserId === LOCAL_BOARD_USER_ID) {
    return { changed: 0 };
  }
  const now = new Date();
  let changed = 0;

  const createdDefs = await tx
    .update(userSecretDefinitions)
    .set({ createdByUserId: targetUserId, updatedAt: now })
    .where(eq(userSecretDefinitions.createdByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: userSecretDefinitions.id });
  changed += createdDefs.length;

  const updatedDefs = await tx
    .update(userSecretDefinitions)
    .set({ updatedByUserId: targetUserId, updatedAt: now })
    .where(eq(userSecretDefinitions.updatedByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: userSecretDefinitions.id });
  changed += updatedDefs.length;

  const retiredSecretReplacements = new Map<string, string>();
  const localBoardOwnedSecrets = await tx
    .select()
    .from(companySecrets)
    .where(eq(companySecrets.ownerUserId, LOCAL_BOARD_USER_ID));

  for (const secret of localBoardOwnedSecrets) {
    const nextCreatedBy =
      secret.createdByUserId === LOCAL_BOARD_USER_ID ? targetUserId : secret.createdByUserId;
    if (secret.scope === "user" && secret.deletedAt === null && secret.userSecretDefinitionId !== null) {
      const existingTargetSecret = await tx
        .select({ id: companySecrets.id })
        .from(companySecrets)
        .where(
          and(
            eq(companySecrets.companyId, secret.companyId),
            eq(companySecrets.scope, "user"),
            eq(companySecrets.userSecretDefinitionId, secret.userSecretDefinitionId),
            eq(companySecrets.ownerUserId, targetUserId),
            isNull(companySecrets.deletedAt),
          ),
        )
        .limit(1)
        .then((rows) => rows[0] ?? null);

      if (existingTargetSecret) {
        await tx
          .update(companySecrets)
          .set({
            status: "deleted",
            deletedAt: now,
            createdByUserId: nextCreatedBy,
            updatedAt: now,
          })
          .where(eq(companySecrets.id, secret.id));
        retiredSecretReplacements.set(secret.id, existingTargetSecret.id);
        changed += 1;
        continue;
      }
    }

    await tx
      .update(companySecrets)
      .set({
        ownerUserId: targetUserId,
        createdByUserId: nextCreatedBy,
        updatedAt: now,
      })
      .where(eq(companySecrets.id, secret.id));
    changed += 1;
  }

  const extraCreatedSecrets = await tx
    .update(companySecrets)
    .set({ createdByUserId: targetUserId, updatedAt: now })
    .where(eq(companySecrets.createdByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: companySecrets.id });
  changed += extraCreatedSecrets.length;

  const duplicateGrantReplacements = new Map<string, string>();
  const localBoardUserGrants = await tx
    .select()
    .from(connectionGrants)
    .where(
      and(
        eq(connectionGrants.kind, "user"),
        eq(connectionGrants.subjectUserId, LOCAL_BOARD_USER_ID),
        ne(connectionGrants.status, "revoked"),
      ),
    );

  for (const grant of localBoardUserGrants) {
    const nextCreatedBy =
      grant.createdByUserId === LOCAL_BOARD_USER_ID ? targetUserId : grant.createdByUserId;
    const existingTargetGrant = await tx
      .select({ id: connectionGrants.id })
      .from(connectionGrants)
      .where(
        and(
          eq(connectionGrants.connectionId, grant.connectionId),
          eq(connectionGrants.subjectUserId, targetUserId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);

    if (existingTargetGrant) {
      duplicateGrantReplacements.set(grant.id, existingTargetGrant.id);
      await tx
        .update(aiProviderDefaults)
        .set({ grantId: existingTargetGrant.id, updatedAt: now })
        .where(eq(aiProviderDefaults.grantId, grant.id));
      await tx
        .update(aiConnectionDefaults)
        .set({ grantId: existingTargetGrant.id, updatedAt: now })
        .where(eq(aiConnectionDefaults.grantId, grant.id));
      await tx
        .update(projects)
        .set({ gitAuthorizationGrantId: existingTargetGrant.id, updatedAt: now })
        .where(eq(projects.gitAuthorizationGrantId, grant.id));
      await tx
        .update(connectionGrants)
        .set({
          status: "revoked",
          revokedAt: now,
          revokedByUserId: targetUserId,
          createdByUserId: nextCreatedBy,
          updatedAt: now,
        })
        .where(eq(connectionGrants.id, grant.id));
      changed += 1;
      continue;
    }

    let secretRefsChanged = false;
    const nextSecretRefs = grant.credentialSecretRefs.map((ref) => {
      const replacementSecretId = retiredSecretReplacements.get(ref.secretId);
      if (replacementSecretId && replacementSecretId !== ref.secretId) {
        secretRefsChanged = true;
        return { ...ref, secretId: replacementSecretId };
      }
      return ref;
    });

    await tx
      .update(connectionGrants)
      .set({
        subjectUserId: targetUserId,
        createdByUserId: nextCreatedBy,
        ...(secretRefsChanged ? { credentialSecretRefs: nextSecretRefs } : {}),
        updatedAt: now,
      })
      .where(eq(connectionGrants.id, grant.id));
    changed += 1;
  }

  const createdGrants = await tx
    .update(connectionGrants)
    .set({ createdByUserId: targetUserId, updatedAt: now })
    .where(eq(connectionGrants.createdByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: connectionGrants.id });
  changed += createdGrants.length;

  const revokedGrants = await tx
    .update(connectionGrants)
    .set({ revokedByUserId: targetUserId, updatedAt: now })
    .where(eq(connectionGrants.revokedByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: connectionGrants.id });
  changed += revokedGrants.length;

  const localBoardMembers = await tx
    .select()
    .from(connectionGrantMembers)
    .where(
      and(
        eq(connectionGrantMembers.subjectType, "user"),
        eq(connectionGrantMembers.subjectId, LOCAL_BOARD_USER_ID),
      ),
    );

  for (const member of localBoardMembers) {
    const resolvedGrantId = duplicateGrantReplacements.get(member.grantId) ?? member.grantId;
    const existingTargetMember = await tx
      .select({ id: connectionGrantMembers.id })
      .from(connectionGrantMembers)
      .where(
        and(
          eq(connectionGrantMembers.grantId, resolvedGrantId),
          eq(connectionGrantMembers.subjectType, "user"),
          eq(connectionGrantMembers.subjectId, targetUserId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);

    if (existingTargetMember) {
      await tx.delete(connectionGrantMembers).where(eq(connectionGrantMembers.id, member.id));
    } else {
      await tx
        .update(connectionGrantMembers)
        .set({ grantId: resolvedGrantId, subjectId: targetUserId })
        .where(eq(connectionGrantMembers.id, member.id));
    }
    changed += 1;
  }

  const delegations = await tx
    .update(connectionGrantDelegations)
    .set({ createdByUserId: targetUserId })
    .where(eq(connectionGrantDelegations.createdByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: connectionGrantDelegations.id });
  changed += delegations.length;

  const localBoardProviderDefaults = await tx
    .select()
    .from(aiProviderDefaults)
    .where(eq(aiProviderDefaults.userId, LOCAL_BOARD_USER_ID));

  for (const row of localBoardProviderDefaults) {
    const existingTargetDefault = await tx
      .select({ id: aiProviderDefaults.id })
      .from(aiProviderDefaults)
      .where(
        and(
          eq(aiProviderDefaults.companyId, row.companyId),
          eq(aiProviderDefaults.userId, targetUserId),
          eq(aiProviderDefaults.provider, row.provider),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);

    if (existingTargetDefault) {
      await tx.delete(aiProviderDefaults).where(eq(aiProviderDefaults.id, row.id));
    } else {
      const resolvedGrantId = row.grantId
        ? (duplicateGrantReplacements.get(row.grantId) ?? row.grantId)
        : null;
      await tx
        .update(aiProviderDefaults)
        .set({ userId: targetUserId, grantId: resolvedGrantId, updatedAt: now })
        .where(eq(aiProviderDefaults.id, row.id));
    }
    changed += 1;
  }

  const localBoardConnectionDefaults = await tx
    .select()
    .from(aiConnectionDefaults)
    .where(eq(aiConnectionDefaults.userId, LOCAL_BOARD_USER_ID));

  for (const row of localBoardConnectionDefaults) {
    const existingTargetDefault = await tx
      .select({ id: aiConnectionDefaults.id })
      .from(aiConnectionDefaults)
      .where(
        and(
          eq(aiConnectionDefaults.companyId, row.companyId),
          eq(aiConnectionDefaults.userId, targetUserId),
          eq(aiConnectionDefaults.provider, row.provider),
          eq(aiConnectionDefaults.method, row.method),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);

    if (existingTargetDefault) {
      await tx.delete(aiConnectionDefaults).where(eq(aiConnectionDefaults.id, row.id));
    } else {
      const resolvedGrantId = row.grantId
        ? (duplicateGrantReplacements.get(row.grantId) ?? row.grantId)
        : null;
      await tx
        .update(aiConnectionDefaults)
        .set({ userId: targetUserId, grantId: resolvedGrantId, updatedAt: now })
        .where(eq(aiConnectionDefaults.id, row.id));
    }
    changed += 1;
  }

  const updatedConnections = await tx
    .update(toolConnections)
    .set({ createdByUserId: targetUserId, updatedAt: now })
    .where(eq(toolConnections.createdByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: toolConnections.id });
  changed += updatedConnections.length;

  const updatedApps = await tx
    .update(toolApplications)
    .set({ ownerUserId: targetUserId, updatedAt: now })
    .where(eq(toolApplications.ownerUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: toolApplications.id });
  changed += updatedApps.length;

  const updatedInstalls = await tx
    .update(toolConnectionInstalls)
    .set({ createdByUserId: targetUserId })
    .where(eq(toolConnectionInstalls.createdByUserId, LOCAL_BOARD_USER_ID))
    .returning({ id: toolConnectionInstalls.id });
  changed += updatedInstalls.length;

  return { changed };
}

export async function repairClaimedLocalBoardAiOwnership(
  db: Db,
): Promise<{ repaired: boolean; targetUserId?: string; changed: number }> {
  const admins = await db
    .select({ userId: instanceUserRoles.userId })
    .from(instanceUserRoles)
    .where(eq(instanceUserRoles.role, "instance_admin"));

  if (admins.some((admin) => admin.userId === LOCAL_BOARD_USER_ID)) {
    return { repaired: false, changed: 0 };
  }
  if (admins.length !== 1) {
    return { repaired: false, changed: 0 };
  }
  const targetUserId = admins[0]?.userId;
  if (!targetUserId || targetUserId === LOCAL_BOARD_USER_ID) {
    return { repaired: false, changed: 0 };
  }

  const { changed } = await db.transaction((tx) =>
    migrateLocalBoardAiOwnershipTx(tx, targetUserId),
  );
  return {
    repaired: changed > 0,
    ...(changed > 0 ? { targetUserId } : {}),
    changed,
  };
}

function createChallenge(now = new Date()): ClaimChallenge {
  return {
    token: randomBytes(24).toString("hex"),
    code: randomBytes(12).toString("hex"),
    createdAt: now,
    expiresAt: new Date(now.getTime() + CLAIM_TTL_MS),
    claimedAt: null,
    claimedByUserId: null,
  };
}

function getChallengeStatus(token: string, code: string | undefined): ChallengeStatus {
  if (!activeChallenge) return "invalid";
  if (activeChallenge.token !== token) return "invalid";
  if (activeChallenge.code !== (code ?? "")) return "invalid";
  if (activeChallenge.claimedAt) return "claimed";
  if (activeChallenge.expiresAt.getTime() <= Date.now()) return "expired";
  return "available";
}

export async function initializeBoardClaimChallenge(
  db: Db,
  opts: { deploymentMode: DeploymentMode },
): Promise<void> {
  if (opts.deploymentMode !== "authenticated") {
    activeChallenge = null;
    return;
  }

  const admins = await db
    .select({ userId: instanceUserRoles.userId })
    .from(instanceUserRoles)
    .where(eq(instanceUserRoles.role, "instance_admin"));

  const onlyLocalBoardAdmin = admins.length === 1 && admins[0]?.userId === LOCAL_BOARD_USER_ID;
  if (!onlyLocalBoardAdmin) {
    activeChallenge = null;
    return;
  }

  if (!activeChallenge || activeChallenge.expiresAt.getTime() <= Date.now() || activeChallenge.claimedAt) {
    activeChallenge = createChallenge();
  }
}

export function getBoardClaimWarningUrl(host: string, port: number): string | null {
  if (!activeChallenge) return null;
  if (activeChallenge.claimedAt || activeChallenge.expiresAt.getTime() <= Date.now()) return null;
  const visibleHost = host === "0.0.0.0" ? "localhost" : host;
  return `http://${visibleHost}:${port}/board-claim/${activeChallenge.token}?code=${activeChallenge.code}`;
}

export function inspectBoardClaimChallenge(token: string, code: string | undefined) {
  const status = getChallengeStatus(token, code);
  return {
    status,
    requiresSignIn: true,
    expiresAt: activeChallenge?.expiresAt?.toISOString() ?? null,
    claimedByUserId: activeChallenge?.claimedByUserId ?? null,
  };
}

export async function claimBoardOwnership(
  db: Db,
  opts: { token: string; code: string | undefined; userId: string },
): Promise<{ status: ChallengeStatus; claimedByUserId?: string }> {
  const status = getChallengeStatus(opts.token, opts.code);
  if (status !== "available") return { status };

  const claimedCompanyIds: string[] = [];
  await db.transaction(async (tx) => {
    const existingTargetAdmin = await tx
      .select({ id: instanceUserRoles.id })
      .from(instanceUserRoles)
      .where(and(eq(instanceUserRoles.userId, opts.userId), eq(instanceUserRoles.role, "instance_admin")))
      .then((rows) => rows[0] ?? null);
    if (!existingTargetAdmin) {
      await tx.insert(instanceUserRoles).values({
        userId: opts.userId,
        role: "instance_admin",
      });
    }

    await tx
      .delete(instanceUserRoles)
      .where(and(eq(instanceUserRoles.userId, LOCAL_BOARD_USER_ID), eq(instanceUserRoles.role, "instance_admin")));

    const allCompanies = await tx.select({ id: companies.id }).from(companies);
    for (const company of allCompanies) {
      claimedCompanyIds.push(company.id);
      const existing = await tx
        .select({ id: companyMemberships.id, status: companyMemberships.status })
        .from(companyMemberships)
        .where(
          and(
            eq(companyMemberships.companyId, company.id),
            eq(companyMemberships.principalType, "user"),
            eq(companyMemberships.principalId, opts.userId),
          ),
        )
        .then((rows) => rows[0] ?? null);

      if (!existing) {
        await notifyChatCompanyAuthorityChange(tx, { companyId: company.id });
        await notifyMuseContactVerification(tx,{companyId:company.id,operatorId:opts.userId});
        await tx.insert(companyMemberships).values({
          companyId: company.id,
          principalType: "user",
          principalId: opts.userId,
          status: "active",
          membershipRole: "owner",
        });
        continue;
      }

      if (existing.status !== "active") {
        await notifyChatCompanyAuthorityChange(tx, { companyId: company.id });
        await notifyMuseContactVerification(tx,{companyId:company.id,operatorId:opts.userId});
        await tx
          .update(companyMemberships)
          .set({ status: "active", membershipRole: "owner", updatedAt: new Date() })
          .where(eq(companyMemberships.id, existing.id));
      }
    }

    await migrateLocalBoardAiOwnershipTx(tx, opts.userId);
  });

  for (const companyId of claimedCompanyIds) {
    await ensureHumanRoleDefaultGrants(db, {
      companyId,
      principalId: opts.userId,
      membershipRole: "owner",
      grantedByUserId: opts.userId,
    });
  }

  if (activeChallenge && activeChallenge.token === opts.token) {
    activeChallenge.claimedAt = new Date();
    activeChallenge.claimedByUserId = opts.userId;
  }

  return { status: "claimed", claimedByUserId: opts.userId };
}
