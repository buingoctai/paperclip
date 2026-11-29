import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { invites } from "@paperclipai/db";

export const INVITE_TOKEN_HEADER = "x-paperclip-invite-token";
const CLAIMED_AT_KEY = "_signupClaimedAt";
const CLAIM_ID_KEY = "_signupClaimId";

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function normalizePath(path: string) {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function readToken(req: Parameters<RequestHandler>[0]): string {
  const header = req.header(INVITE_TOKEN_HEADER)?.trim();
  if (header) return header;
  const body = req.body as { inviteToken?: unknown } | undefined;
  return typeof body?.inviteToken === "string" ? body.inviteToken.trim() : "";
}

/**
 * Invite-only signup gate. Mounted before the Better Auth handler. When
 * `authDisableSignUp` is true, `POST /api/auth/sign-up/email` is allowed only
 * with a valid, unaccepted human invite token, and each invite can mint at
 * most one account (claimed atomically; released if Better Auth rejects).
 */
export function inviteOnlySignupGate(db: Db, opts: { authDisableSignUp: boolean }): RequestHandler {
  return async (req, res, next) => {
    if (!opts.authDisableSignUp) return next();
    if (req.method !== "POST" || normalizePath(req.path) !== "/api/auth/sign-up/email") return next();
    try {
      const token = readToken(req);
      if (!token) {
        res.status(403).json({
          code: "SIGN_UP_INVITE_REQUIRED",
          error: "Sign-up is invite-only. A valid invitation link is required.",
        });
        return;
      }
      const invalid = () =>
        res.status(403).json({
          code: "INVALID_INVITE_TOKEN",
          error: "Invitation link is invalid, expired, revoked, or does not permit user sign-up.",
        });
      const invite = await db
        .select()
        .from(invites)
        .where(eq(invites.tokenHash, hashToken(token)))
        .then((rows) => rows[0] ?? null);
      const humanAllowed =
        invite &&
        (invite.inviteType === "bootstrap_ceo" ||
          invite.allowedJoinTypes === "human" ||
          invite.allowedJoinTypes === "both");
      if (
        !invite ||
        invite.revokedAt !== null ||
        invite.acceptedAt !== null ||
        invite.expiresAt.getTime() <= Date.now() ||
        !humanAllowed
      ) {
        invalid();
        return;
      }

      const claimId = crypto.randomUUID();
      const claimed = await db
        .update(invites)
        .set({
          defaultsPayload: sql`coalesce(${invites.defaultsPayload}, '{}'::jsonb) || jsonb_build_object(${CLAIMED_AT_KEY}::text, ${new Date().toISOString()}::text, ${CLAIM_ID_KEY}::text, ${claimId}::text)`,
        })
        .where(
          and(
            eq(invites.id, invite.id),
            sql`not (coalesce(${invites.defaultsPayload}, '{}'::jsonb) ? ${CLAIMED_AT_KEY}::text)`,
            sql`${invites.revokedAt} is null and ${invites.acceptedAt} is null and ${invites.expiresAt} > now()`,
          ),
        )
        .returning({ id: invites.id });
      if (claimed.length === 0) {
        invalid();
        return;
      }

      res.once("finish", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) return;
        void db
          .update(invites)
          .set({
            defaultsPayload: sql`${invites.defaultsPayload} - ${CLAIMED_AT_KEY}::text - ${CLAIM_ID_KEY}::text`,
          })
          .where(and(eq(invites.id, invite.id), sql`${invites.defaultsPayload} ->> ${CLAIM_ID_KEY}::text = ${claimId}::text`))
          .catch(() => undefined);
      });
      next();
    } catch (err) {
      next(err);
    }
  };
}
