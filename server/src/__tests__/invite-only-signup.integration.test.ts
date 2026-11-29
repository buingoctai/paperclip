import { createHash } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, invites, authUsers } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { createBetterAuthHandler, createBetterAuthInstance } from "../auth/better-auth.js";
import { inviteOnlySignupGate } from "../auth/invite-only-signup.js";
import type { Config } from "../config.js";

const ORIGIN = "http://127.0.0.1:41998";
const support = await getEmbeddedPostgresTestSupport();
const describeDb = support.supported ? describe : describe.skip;
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const future = () => new Date(Date.now() + 3600_000);

describeDb("invite-only signup gate", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let db!: ReturnType<typeof createDb>;
  let app!: express.Express;
  const prev = process.env.BETTER_AUTH_SECRET;
  const prevRl = process.env.PAPERCLIP_AUTH_RATE_LIMIT_ENABLED;

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "invite-only-signup-test-secret";
    process.env.PAPERCLIP_AUTH_RATE_LIMIT_ENABLED = "false";
    database = await startEmbeddedPostgresTestDatabase("paperclip-invite-only-signup-");
    db = createDb(database.connectionString);
    const config = {
      deploymentMode: "authenticated", deploymentExposure: "private", authBaseUrlMode: "explicit",
      authPublicBaseUrl: ORIGIN, authDisableSignUp: true, allowedHostnames: ["127.0.0.1"], port: 41998,
    } as unknown as Config;
    app = express();
    app.use(express.json());
    app.use(inviteOnlySignupGate(db, { authDisableSignUp: true }));
    app.all("/api/auth/{*authPath}", createBetterAuthHandler(createBetterAuthInstance(db, config, [ORIGIN])));
  }, 30_000);

  afterAll(async () => {
    await database?.cleanup();
    if (prev === undefined) delete process.env.BETTER_AUTH_SECRET; else process.env.BETTER_AUTH_SECRET = prev;
    if (prevRl === undefined) delete process.env.PAPERCLIP_AUTH_RATE_LIMIT_ENABLED; else process.env.PAPERCLIP_AUTH_RATE_LIMIT_ENABLED = prevRl;
  });

  const userCount = async () => (await db.select().from(authUsers)).length;
  const signUp = (email: string, token?: string, password = "correct-horse-battery") => {
    const r = request(app).post("/api/auth/sign-up/email").set("origin", ORIGIN);
    if (token) r.set("X-Paperclip-Invite-Token", token);
    return r.send({ name: "N", email, password });
  };
  const mkInvite = (token: string, over: Partial<typeof invites.$inferInsert> = {}) =>
    db.insert(invites).values({ tokenHash: hash(token), expiresAt: future(), allowedJoinTypes: "human", ...over });

  it("rejects missing token with SIGN_UP_INVITE_REQUIRED", async () => {
    const res = await signUp("a@example.com");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("SIGN_UP_INVITE_REQUIRED");
    expect(await userCount()).toBe(0);
  });

  it("rejects fake, expired, revoked, accepted and agent-only tokens", async () => {
    await mkInvite("expired", { expiresAt: new Date(Date.now() - 1000) });
    await mkInvite("revoked", { revokedAt: new Date() });
    await mkInvite("accepted", { acceptedAt: new Date() });
    await mkInvite("agentonly", { allowedJoinTypes: "agent" });
    for (const t of ["fake", "expired", "revoked", "accepted", "agentonly"]) {
      const res = await signUp(`${t}@example.com`, t);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("INVALID_INVITE_TOKEN");
    }
    expect(await userCount()).toBe(0);
  });

  it("allows one signup per invite, releases on failure, then signs in", async () => {
    await mkInvite("good");
    const short = await signUp("b@example.com", "good", "short");
    expect(short.status).toBeGreaterThanOrEqual(400);
    expect(short.status).not.toBe(403);
    const ok = await signUp("b@example.com", "good");
    expect(ok.status).toBe(200);
    const second = await signUp("c@example.com", "good");
    expect(second.status).toBe(403);
    expect(await userCount()).toBe(1);
    const signIn = await request(app).post("/api/auth/sign-in/email").set("origin", ORIGIN)
      .send({ email: "b@example.com", password: "correct-horse-battery" });
    expect(signIn.status).toBe(200);
  });

  it("accepts bootstrap_ceo invites and body inviteToken", async () => {
    await mkInvite("ceo", { inviteType: "bootstrap_ceo", allowedJoinTypes: "agent" });
    const res = await request(app).post("/api/auth/sign-up/email").set("origin", ORIGIN)
      .send({ name: "C", email: "ceo@example.com", password: "correct-horse-battery", inviteToken: "ceo" });
    expect(res.status).toBe(200);
  });
});
