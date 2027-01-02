import express from "express";
import { analogueIds } from "./analogues.js";
import { isXpress, loadSettings, usesXpressLevels, validXpressLevel } from "./exercise-load.js";
import { exportWorkout } from "./history-export.js";
import { starterExerciseIds } from "./catalog.js";
import { registerWorkoutPlanRoutes } from "./workout-plans.js";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { OAuth2Client } from "google-auth-library";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { BigNumber } from "@prisma/orm-postgres/runtime";
import { and, or } from "@prisma/orm-postgres/orm-client";
import { sessions, programs, nutritionEntries, required } from "./queries.js";
import { db } from "./database.js";
import { z } from "zod";
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import {
  calculateProteinTarget,
  emptyNutrients,
  localDateKey,
  localDateToUtc,
  nextLocalDate,
  nextWorkoutDay,
  scaleNutrients,
  shouldSuggestIncrease,
  sumNutrients,
  volume,
  type Nutrients,
  type ProteinTargetMode,
} from "./domain.js";
import {
  createNutritionPhotoRouter,
  type AutomaticNutritionInput,
} from "./nutrition/photo-routes.js";
import { PrivateFoodPhotoStore } from "./nutrition/food-image.js";

const app = express();
const nutritionPhotoStore = new PrivateFoodPhotoStore();
const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32)
  throw new Error("JWT_SECRET must be at least 32 characters");
app.set("trust proxy", 1);
app.use(
  helmet({
    contentSecurityPolicy: false,
    // Google Identity Services returns the OAuth token to its opener. The
    // default `same-origin` policy severs that relationship for the Google
    // popup, leaving the login page waiting forever after account selection.
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  }),
);
app.use(
  cors({ origin: process.env.ORIGIN?.split(",") || false, credentials: true }),
);
app.use(express.json({ limit: "1mb" }));
app.use(
  (pinoHttp as any)({
    enabled: process.env.NODE_ENV !== "test",
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.headers.x-kirfit-device",
      ],
      censor: "[Redacted]",
    },
  }),
);
const asyncRoute =
  (fn: (req: any, res: any, next: any) => any) =>
  (req: any, res: any, next: any) =>
    Promise.resolve(fn(req, res, next)).catch(next);
const auth = asyncRoute(async (req: any, res: any, next: any) => {
  const token = req.headers.authorization?.replace(/^Bearer /, "");
  if (!token) return res.status(401).json({ error: "Authentication required" });
  try {
    req.auth = jwt.verify(token, secret);
    next();
  } catch {
    return res.status(401).json({ error: "Invalid session" });
  }
});
const nutritionPhotoAuth = asyncRoute(async (req: any, res: any, next: any) => {
  const bearer = req.headers.authorization?.replace(/^Bearer /, "");
  if (bearer) {
    try {
      req.auth = jwt.verify(bearer, secret);
      return next();
    } catch {
      return res.status(401).json({ error: "Invalid token" });
    }
  }
  const device = String(req.headers["x-kirfit-device"] || "");
  if (!/^[0-9a-f-]{20,80}$/i.test(device))
    return res.status(401).json({ error: "Authentication required" });
  req.auth = {
    sub: `guest-${createHash("sha256")
      .update(`${req.ip}\0${device}`)
      .digest("hex")}`,
    guest: true,
  };
  return next();
});
const userId = (req: any) => req.auth.sub as string;

const rpName = "Kir Fit";
const expectedOrigins = process.env.ORIGIN?.split(",").filter(Boolean) || [
  "http://localhost:5173",
];
const expectedOrigin =
  expectedOrigins.length === 1 ? expectedOrigins[0] : expectedOrigins;
const rpID = process.env.RP_ID || new URL(expectedOrigins[0]).hostname;
const passkeyChallengeLifetimeMs = 5 * 60_000;

const num = (v: any) => Number(v);
const decimal = (value: number) => new BigNumber(value);
const nutritionSettingsSchema = z
  .object({
    heightCm: z
      .number()
      .int()
      .min(100, "height_cm_too_low")
      .max(250, "height_cm_too_high")
      .nullable()
      .optional(),
    goalWeightKg: z
      .number()
      .min(30, "goal_weight_too_low")
      .max(500, "goal_weight_too_high")
      .nullable()
      .optional(),
    proteinTargetMode: z.enum(["automatic", "manual"]).optional(),
    manualProteinTargetGrams: z
      .number()
      .int()
      .min(20, "protein_target_too_low")
      .max(400, "protein_target_too_high")
      .nullable()
      .optional(),
  })
  .strict();
const nutrientSchema = z
  .object({
    calories: z.number().nonnegative().max(100_000),
    proteinGrams: z.number().nonnegative().max(10_000),
    fatGrams: z.number().nonnegative().max(10_000),
    carbsGrams: z.number().nonnegative().max(10_000),
    fiberGrams: z.number().nonnegative().max(10_000),
  })
  .strict();
const nutritionItemSchema = nutrientSchema.extend({
  name: z.string().trim().min(1).max(120),
  amountGrams: z.number().nonnegative().max(100_000).nullable().optional(),
});
const entryFieldsSchema = z
  .object({
    occurredAt: z.string().datetime({ offset: true }),
    mealType: z
      .enum(["breakfast", "lunch", "dinner", "snack", "other"])
      .nullable()
      .optional(),
    title: z.string().trim().max(160).nullable().optional(),
    consumedPercent: z.number().min(0).max(100),
    items: z.array(nutritionItemSchema).min(1).max(50),
  })
  .strict();
const createEntrySchema = entryFieldsSchema.extend({
  analysisId: z.string().uuid().optional(),
});
const localDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    );
  }, "invalid_local_date");

function validTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}
const timeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine(validTimeZone, "invalid_timezone");

app.get("/api/health", (_req, res) =>
  res.json({ ok: true, version: process.env.APP_VERSION || "dev" }),
);
app.post(
  "/api/auth/login",
  rateLimit({ windowMs: 15 * 60_000, limit: 10 }),
  asyncRoute(async (req, res) => {
    const body = z
      .object({ username: z.string().min(1), password: z.string().min(1) })
      .parse(req.body);
    const user = await db.orm.public.User.where({
      username: body.username,
    }).first();
    if (
      !user?.passwordHash ||
      !(await bcrypt.compare(body.password, user.passwordHash))
    )
      return res.status(401).json({ error: "Invalid login" });
    res.json(authResponse(user));
  }),
);
app.post(
  "/api/auth/google",
  rateLimit({ windowMs: 15 * 60_000, limit: 30 }),
  asyncRoute(async (req, res) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId)
      return res
        .status(503)
        .json({ error: "Google sign-in is not configured" });
    const body = z
      .union([
        z.object({ credential: z.string().min(20) }),
        z.object({ accessToken: z.string().min(20) }),
      ])
      .parse(req.body);
    let p: any;
    if ("credential" in body) {
      const ticket = await new OAuth2Client(clientId).verifyIdToken({
        idToken: body.credential,
        audience: clientId,
      });
      p = ticket.getPayload();
    } else {
      const [tokenResponse, userResponse] = await Promise.all([
        fetch(
          `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(body.accessToken)}`,
        ),
        fetch("https://openidconnect.googleapis.com/v1/userinfo", {
          headers: { Authorization: `Bearer ${body.accessToken}` },
        }),
      ]);
      if (!tokenResponse.ok || !userResponse.ok)
        return res
          .status(401)
          .json({ error: "Google account could not be verified" });
      const tokenInfo: any = await tokenResponse.json();
      if (tokenInfo.aud !== clientId)
        return res
          .status(401)
          .json({ error: "Google token belongs to another application" });
      p = await userResponse.json();
    }
    if (!p?.sub || !p.email || p.email_verified === false)
      return res
        .status(401)
        .json({ error: "Google account could not be verified" });
    let user = await db.orm.public.User.where((r) =>
      or(r.googleSub.eq(p.sub), r.email.eq(p.email)),
    ).first();
    if (!user) {
      user = await db.orm.public.User.create({
        username: `google-${p.sub}`,
        googleSub: p.sub,
        email: p.email,
        displayName: p.name || p.email.split("@")[0],
      });
      await provisionStarterProgram(user.id);
    } else if (!user.googleSub)
      user = await required(
        db.orm.public.User.where({ id: user.id }).updateFirst({
          googleSub: p.sub,
          email: p.email,
        }),
      );
    res.json(authResponse(user));
  }),
);

app.post(
  "/api/auth/webauthn/register-options",
  rateLimit({ windowMs: 15 * 60_000, limit: 10 }),
  asyncRoute(async (_req, res) => {
    await db.orm.public.PasskeyChallenge.where((r) =>
      r.expiresAt.lt(new Date()),
    ).deleteAndCount();
    const userHandle = randomBytes(32).toString("base64url");
    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userID: Buffer.from(userHandle, "base64url"),
      userName: `passkey-${userHandle.slice(0, 12)}`,
      userDisplayName: rpName,
      attestationType: "none",
      authenticatorSelection: {
        residentKey: "required",
        requireResidentKey: true,
        userVerification: "required",
      },
    });
    const ceremony = await db.orm.public.PasskeyChallenge.create({
      challenge: options.challenge,
      purpose: "register",
      userHandle,
      expiresAt: new Date(Date.now() + passkeyChallengeLifetimeMs),
    });
    res.json({ options, ceremonyId: ceremony.id });
  }),
);

app.post(
  "/api/auth/webauthn/register-verify",
  rateLimit({ windowMs: 15 * 60_000, limit: 10 }),
  asyncRoute(async (req, res) => {
    const body = z
      .object({ ceremonyId: z.string().min(1), response: z.unknown() })
      .parse(req.body);
    const ceremony = await consumePasskeyChallenge(body.ceremonyId, "register");
    if (!ceremony.userHandle)
      return res.status(400).json({ error: "Invalid registration state" });
    const registrationResponse = body.response as any;
    const verification = await verifyRegistrationResponse({
      response: registrationResponse,
      expectedChallenge: ceremony.challenge,
      expectedOrigin,
      expectedRPID: rpID,
    });
    if (!verification.verified || !verification.registrationInfo)
      return res.status(400).json({ error: "Verification failed" });

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;
    const user = await db.orm.public.User.create({
      username: `passkey-${ceremony.userHandle}`,
      displayName: "",
      authenticators: (q) =>
        q.create({
          credentialID: credential.id,
          credentialPublicKey: Buffer.from(credential.publicKey),
          counter: BigInt(credential.counter),
          credentialDeviceType,
          credentialBackedUp,
          transports:
            registrationResponse.response?.transports?.join(",") ?? null,
        }),
    });
    try {
      await provisionStarterProgram(user.id);
    } catch (error) {
      await required(db.orm.public.User.where({ id: user.id }).deleteFirst());
      throw error;
    }
    res.json({ ...authResponse(user), needsDisplayName: true });
  }),
);

app.post(
  "/api/auth/webauthn/login-options",
  rateLimit({ windowMs: 15 * 60_000, limit: 20 }),
  asyncRoute(async (_req, res) => {
    await db.orm.public.PasskeyChallenge.where((r) =>
      r.expiresAt.lt(new Date()),
    ).deleteAndCount();
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: "required",
    });
    const ceremony = await db.orm.public.PasskeyChallenge.create({
      challenge: options.challenge,
      purpose: "login",
      expiresAt: new Date(Date.now() + passkeyChallengeLifetimeMs),
    });
    res.json({ options, ceremonyId: ceremony.id });
  }),
);

app.post(
  "/api/auth/webauthn/login-verify",
  rateLimit({ windowMs: 15 * 60_000, limit: 20 }),
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        ceremonyId: z.string().min(1),
        response: z.object({ id: z.string().min(1) }).passthrough(),
      })
      .parse(req.body);
    const ceremony = await consumePasskeyChallenge(body.ceremonyId, "login");
    const authenticator = await db.orm.public.Authenticator.where({
      credentialID: body.response.id,
    })
      .include("user")
      .first();
    if (!authenticator)
      return res.status(400).json({ error: "Authenticator not found" });
    const verification = await verifyAuthenticationResponse({
      response: body.response as any,
      expectedChallenge: ceremony.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      credential: {
        id: authenticator.credentialID,
        publicKey: Uint8Array.from(authenticator.credentialPublicKey),
        counter: Number(authenticator.counter),
        transports: authenticator.transports
          ? (authenticator.transports.split(",") as any)
          : undefined,
      },
    });
    if (!verification.verified)
      return res.status(400).json({ error: "Verification failed" });
    await required(
      db.orm.public.Authenticator.where({ id: authenticator.id }).updateFirst({
        counter: BigInt(verification.authenticationInfo.newCounter),
      }),
    );
    res.json(authResponse(authenticator.user));
  }),
);

app.patch(
  "/api/settings/profile",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({ displayName: z.string().trim().min(1).max(80).optional() })
      .extend(nutritionSettingsSchema.shape)
      .strict()
      .refine((value) => Object.keys(value).length > 0, "empty_profile_patch")
      .parse(req.body);
    const current = await db.orm.public.User.where({
      id: userId(req),
    }).firstOrThrow();
    validateEffectiveNutritionSettings(current, body);
    const { goalWeightKg, ...patch } = body;
    const user = await required(
      db.orm.public.User.where({ id: userId(req) }).updateFirst({
        ...patch,
        ...(goalWeightKg !== undefined && {
          goalWeightKg: goalWeightKg === null ? null : decimal(goalWeightKg),
        }),
      }),
    );
    res.json({
      displayName: user.displayName,
      ...(await nutritionProfileResponse(userId(req), user)),
    });
  }),
);

app.get(
  "/api/settings/profile",
  auth,
  asyncRoute(async (req, res) => {
    const user = await db.orm.public.User.where({ id: userId(req) })
      .select(
        "displayName",
        "heightCm",
        "startingWeightKg",
        "goalWeightKg",
        "proteinTargetMode",
        "manualProteinTargetGrams",
        "googleSub",
      )
      .include("authenticators", (a) => a.count())
      .firstOrThrow();
    res.json({
      displayName: user.displayName,
      ...(await nutritionProfileResponse(userId(req), user)),
      googleLinked: Boolean(user.googleSub),
      hasPasskey: user.authenticators > 0,
    });
  }),
);

app.get(
  "/api/settings/nutrition",
  auth,
  asyncRoute(async (req, res) => {
    const user = await db.orm.public.User.where({ id: userId(req) })
      .select(
        "heightCm",
        "startingWeightKg",
        "goalWeightKg",
        "proteinTargetMode",
        "manualProteinTargetGrams",
      )
      .firstOrThrow();
    res.json(await nutritionProfileResponse(userId(req), user));
  }),
);

app.patch(
  "/api/settings/nutrition",
  auth,
  asyncRoute(async (req, res) => {
    const body = nutritionSettingsSchema
      .refine((value) => Object.keys(value).length > 0, "empty_nutrition_patch")
      .parse(req.body);
    const current = await db.orm.public.User.where({
      id: userId(req),
    }).firstOrThrow();
    validateEffectiveNutritionSettings(current, body);
    const { goalWeightKg, ...patch } = body;
    const user = await required(
      db.orm.public.User.where({ id: userId(req) }).updateFirst({
        ...patch,
        ...(goalWeightKg !== undefined && {
          goalWeightKg: goalWeightKg === null ? null : decimal(goalWeightKg),
        }),
      }),
    );
    res.json(await nutritionProfileResponse(userId(req), user));
  }),
);

app.post(
  "/api/settings/passkeys/register-options",
  auth,
  rateLimit({ windowMs: 15 * 60_000, limit: 10 }),
  asyncRoute(async (req, res) => {
    const user = await db.orm.public.User.where({ id: userId(req) })
      .include("authenticators")
      .firstOrThrow();
    if (!user.googleSub)
      return res.status(400).json({ error: "Google account required" });
    if (user.authenticators.length)
      return res.status(409).json({ error: "A passkey is already registered" });

    await db.orm.public.PasskeyChallenge.where((r) =>
      r.expiresAt.lt(new Date()),
    ).deleteAndCount();
    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userID: Buffer.from(user.id),
      userName: user.email || user.username,
      userDisplayName: user.displayName || user.email || user.username,
      attestationType: "none",
      authenticatorSelection: {
        residentKey: "required",
        requireResidentKey: true,
        userVerification: "required",
      },
    });
    const ceremony = await db.orm.public.PasskeyChallenge.create({
      challenge: options.challenge,
      purpose: "link-passkey",
      userHandle: user.id,
      expiresAt: new Date(Date.now() + passkeyChallengeLifetimeMs),
    });
    res.json({ options, ceremonyId: ceremony.id });
  }),
);

app.post(
  "/api/settings/passkeys/register-verify",
  auth,
  rateLimit({ windowMs: 15 * 60_000, limit: 10 }),
  asyncRoute(async (req, res) => {
    const body = z
      .object({ ceremonyId: z.string().min(1), response: z.unknown() })
      .parse(req.body);
    const uid = userId(req);
    const ceremony = await consumePasskeyChallenge(
      body.ceremonyId,
      "link-passkey",
    );
    if (ceremony.userHandle !== uid)
      return res.status(400).json({ error: "Invalid registration state" });

    const user = await db.orm.public.User.where({ id: uid })
      .include("authenticators")
      .firstOrThrow();
    if (!user.googleSub)
      return res.status(400).json({ error: "Google account required" });
    if (user.authenticators.length)
      return res.status(409).json({ error: "A passkey is already registered" });

    const registrationResponse = body.response as any;
    const verification = await verifyRegistrationResponse({
      response: registrationResponse,
      expectedChallenge: ceremony.challenge,
      expectedOrigin,
      expectedRPID: rpID,
    });
    if (!verification.verified || !verification.registrationInfo)
      return res.status(400).json({ error: "Verification failed" });

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;
    await db.orm.public.Authenticator.create({
      userId: uid,
      credentialID: credential.id,
      credentialPublicKey: Buffer.from(credential.publicKey),
      counter: BigInt(credential.counter),
      credentialDeviceType,
      credentialBackedUp,
      transports: registrationResponse.response?.transports?.join(",") ?? null,
    });
    res.json({ hasPasskey: true });
  }),
);

app.get(
  "/api/dashboard",
  auth,
  asyncRoute(async (req, res) => {
    const uid = userId(req);
    const program = await programs(db)
      .where({ userId: uid, active: true })
      .first();
    const last = await db.orm.public.WorkoutSession.where({
      userId: uid,
      status: "completed",
    })
      .orderBy((r) => r.finishedAt.desc())
      .include("exercises", (q) => q.include("sets").include("exercise"))
      .first();
    const weights = await db.orm.public.BodyWeightEntry.where({ userId: uid })
      .orderBy((r) => r.date.asc())
      .all();
    const u = await db.orm.public.User.where({ id: uid }).firstOrThrow();
    const achievements =
      last?.exercises
        .flatMap((x) =>
          shouldSuggestIncrease(x.sets, x.plannedSets, x.maxReps)
            ? [
                `${x.exercise.nameEn}: ${x.maxReps}/${x.maxReps}/${x.maxReps} reached`,
              ]
            : [],
        )
        .slice(0, 3) || [];
    const localDate = req.get("X-Kirfit-Local-Date");
    const dayAnchor =
      localDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(localDate) &&
      Number.isFinite(Date.parse(localDate))
        ? new Date(`${localDate}T12:00:00`)
        : new Date();
    const nextWorkout = program?.dayAssignments.length
      ? nextWorkoutDay(
          dayAnchor,
          program.preferredWeekdays.filter((day) => day !== null),
        )
      : null;
    const assignment = program?.dayAssignments.find(
      (day) => day.weekday === nextWorkout?.getDay(),
    );
    const template =
      program?.templates.find((item) => item.id === assignment?.templateId) ||
      program?.templates[0];
    res.json({
      displayName: u.displayName,
      nextWorkout,
      templates: program?.templates.map(({ id, name }) => ({ id, name })) ?? [],
      template: template
        ? {
            id: template.id,
            name: template.name,
            exerciseCount: template.exercises.length,
          }
        : null,
      last: last ? sessionSummary(last) : null,
      currentWeight: weights.at(-1) ? num(weights.at(-1)!.weight) : null,
      weightChange:
        weights.at(-1) && u.startingWeightKg
          ? num(weights.at(-1)!.weight) - num(u.startingWeightKg)
          : null,
      achievements,
    });
  }),
);

registerWorkoutPlanRoutes(app, db, auth, asyncRoute, userId);

app.get(
  "/api/workouts/active",
  auth,
  asyncRoute(async (req, res) => {
    const session = await sessions(db)
      .where({ userId: userId(req), status: "active" })
      .orderBy((r) => r.startedAt.desc())
      .first();
    res.json(session ? serializeSession(session) : null);
  }),
);
app.post(
  "/api/workouts/start",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        templateId: z.string(),
        restartSessionId: z.string().min(1).optional(),
        clientMutationId: z.string().uuid(),
        introWeeks: z.boolean().optional(),
      })
      .parse(req.body);
    const existing = await sessions(db)
      .where({ clientMutationId: body.clientMutationId, userId: userId(req), templateId: body.templateId })
      .first();
    if (existing) return res.json(serializeSession(existing));
    const template = await db.orm.public.WorkoutTemplate.where({
      id: body.templateId,
      archived: false,
    })
      .where((r) => r.program.some({ userId: userId(req) }))
      .include("exercises", (q) =>
        q
          .orderBy((r) => r.sortOrder.asc())
          .include("exercise", (q) =>
            q
              .include("images")
              .include("machines", (q) =>
                q.where({ userId: userId(req), archived: false }),
              ),
          ),
      )
      .firstOrThrow();
    const ids = template.exercises.map((entry) => entry.exerciseId);
    const previousWorkout = await db.orm.public.WorkoutSession.where({
      userId: userId(req),
      templateId: template.id,
      status: "completed",
    })
      .with(
        (q) =>
          template.orderChangedAt &&
          q.where((s) => s.startedAt.gte(template.orderChangedAt!)),
      )
      .where((s) =>
        s.exercises.some((e) => and(e.exerciseId.in(ids), e.sets.some())),
      )
      .orderBy([
        (s) => s.finishedAt.desc(),
        (s) => s.startedAt.desc(),
        (s) => s.id.desc(),
      ])
      .include("exercises", (q) =>
        q
          .where((e) => and(e.exerciseId.in(ids), e.sets.some()))
          .select("exerciseId")
          .include("sets", (sets) =>
            sets
              .orderBy((s) => s.completedAt.asc())
              .limit(1)
              .select("completedAt"),
          ),
      )
      .first();
    const firstSetTimes = new Map(
      previousWorkout?.exercises.map(
        (entry) =>
          [entry.exerciseId, entry.sets[0]?.completedAt.getTime()] as const,
      ),
    );
    const firstSetTime = (id: string) =>
      firstSetTimes.get(id) ?? Number.MAX_SAFE_INTEGER;
    // The template order breaks ties and supplies the order for exercises not logged.
    const orderedExercises = [...template.exercises].sort(
      (a, b) => firstSetTime(a.exerciseId) - firstSetTime(b.exerciseId),
    );
    const previousInputs = new Map(
      await Promise.all(
        template.exercises.map(async (templateExercise) => {
          const previousExercise = await db.orm.public.WorkoutExercise.where({
            exerciseId: templateExercise.exerciseId,
          })
            .where((r) =>
              r.session.some({
                userId: userId(req),
                status: "completed",
              }),
            )
            .where((r) => r.sets.some())
            .orderBy((r) => r.session.finishedAt.desc())
            .include("sets", (q) =>
              q
                .orderBy([
                  (r) => r.completedAt.desc(),
                  (r) => r.setNumber.desc(),
                ])
                .limit(1),
            )
            .first();
          const previousSet = previousExercise?.sets[0];
          return [
            templateExercise.exerciseId,
            previousSet
              ? {
                  weight: isXpress(templateExercise.exerciseId) &&
                    previousExercise.measurementUnit !== templateExercise.measurementUnit
                    ? null : previousSet.weight,
                  reps: previousSet.reps,
                  rir: previousSet.rir,
                }
              : null,
          ] as const;
        }),
      ),
    );
    const session = await db.transaction(async (tx) => {
      // Recheck after loading history. Archiving and restarting must not race
      // between discarding the old workout and creating its replacement.
      await tx.orm.public.WorkoutTemplate.where({ id: template.id, archived: false })
        .forUpdate().firstOrThrow();
      if (body.restartSessionId) {
        await required(tx.orm.public.WorkoutSession.where({
          id: body.restartSessionId, userId: userId(req), templateId: template.id, status: "active",
        }).deleteFirst());
      }
      return sessions(tx).create({
        userId: userId(req),
        templateId: template.id,
        clientMutationId: body.clientMutationId,
        exercises: (q) =>
          q.create(
            orderedExercises.map((t, index) => {
              if (!t.exercise) throw new Error("Missing template exercise");
              const previous = previousInputs.get(t.exerciseId);
              return {
                exerciseId: t.exerciseId,
                sortOrder: index + 1,
                plannedSets:
                  body.introWeeks && t.exercise.exerciseType === "compound"
                    ? Math.min(2, t.sets)
                    : t.sets,
                minReps: t.minReps,
                maxReps: t.maxReps,
                restSeconds: t.restSeconds,
                increment: t.increment,
                measurementUnit: t.measurementUnit,
                customName: t.customName,
                notes: t.notes,
                lastWeight: previous?.weight ?? null,
                lastReps: previous?.reps ?? null,
                lastRir: previous?.rir ?? null,
                exerciseNameSnapshot: t.exercise.nameEn,
                machineId: t.exercise.machines[0]?.id ?? null,
                machineSettingsSnapshot: t.exercise.machines[0]
                  ? {
                      seat: t.exercise.machines[0].seatSetting,
                      backrest: t.exercise.machines[0].backrestSetting,
                    }
                  : null,
              };
            }),
          ),
      });
    });
    res.status(201).json(serializeSession(session));
  }),
);
// Add catalogue equipment only to this active session, never to its template.
app.post(
  "/api/workouts/:sessionId/exercises",
  auth,
  asyncRoute(async (req, res) => {
    const { exerciseId, replaceId } = z
      .object({
        exerciseId: z.string().min(1).max(120),
        replaceId: z.string().min(1).max(120).optional(),
      })
      .parse(req.body);
    const sessionId = String(req.params.sessionId);
    const uid = userId(req);
    const session = await db.transaction(async (tx) => {
      // Serialize additions per session: retries/concurrent clicks cannot duplicate a model.
      const owned = await tx.orm.public.WorkoutSession.where({
        id: sessionId,
        userId: uid,
        status: "active",
      })
        .forUpdate()
        .first();
      if (!owned)
        throw Object.assign(new Error("Active workout not found"), {
          status: 404,
        });
      const exercise = await tx.orm.public.Exercise.where({
        id: exerciseId,
        archived: false,
      })
        .include("machines", (q) => q.where({ userId: uid, archived: false }))
        .firstOrThrow();
      const existing = await tx.orm.public.WorkoutExercise.where({
        sessionId,
        exerciseId,
      }).first();
      // Lock before checking sets so a concurrent insert either wins or
      // targets a retired row ID. Never relabel a row used by offline writes.
      const source = replaceId
        ? await tx.orm.public.WorkoutExercise.where({
            id: replaceId,
            sessionId,
          })
            .forUpdate()
            .first()
        : null;
      if (replaceId) {
        if (
          !source ||
          existing ||
          !analogueIds(source.exerciseId).includes(exerciseId)
        )
          throw Object.assign(new Error("Cannot replace machine"), {
            status: 409,
          });
        const removed = await tx.orm.public.WorkoutExercise.where({
          id: replaceId,
          sessionId,
        })
          .where((e) => e.sets.none())
          .deleteAndCount();
        if (!removed)
          throw Object.assign(new Error("Machine already started"), {
            status: 409,
          });
      }
      if (!existing) {
        const last = source
          ? null
          : await tx.orm.public.WorkoutExercise.where({ sessionId }).aggregate(
              (a) => ({ sortOrder: a.max("sortOrder") }),
            );
        const previous = await tx.orm.public.WorkoutExercise.where({
          exerciseId,
        })
          .where((r) => r.session.some({ userId: uid, status: "completed" }))
          .where((r) => r.sets.some())
          .orderBy((r) => r.session.finishedAt.desc())
          .include("sets", (q) =>
            q
              .orderBy([(r) => r.completedAt.desc(), (r) => r.setNumber.desc()])
              .limit(1),
          )
          .first();
        const previousSet = previous?.sets[0];
        const defaults = loadSettings(exerciseId, num(exercise.defaultIncrement));
        await tx.orm.public.WorkoutExercise.create({
          sessionId,
          exerciseId,
          sortOrder: source?.sortOrder ?? (last?.sortOrder ?? 0) + 1,
          plannedSets:
            source?.plannedSets ??
            previous?.plannedSets ??
            exercise.defaultSets,
          minReps: source?.minReps ?? exercise.minReps,
          maxReps: source?.maxReps ?? exercise.maxReps,
          restSeconds:
            source?.restSeconds ??
            previous?.restSeconds ??
            exercise.defaultRestSeconds,
          increment: previous?.increment ?? decimal(defaults.increment),
          measurementUnit: previous?.measurementUnit ?? defaults.measurementUnit,
          customName: previous?.customName ?? null,
          notes: previous?.notes ?? null,
          lastWeight: previousSet?.weight ?? null,
          lastReps: previousSet?.reps ?? null,
          lastRir: previousSet?.rir ?? null,
          exerciseNameSnapshot: exercise.nameEn,
          machineId: exercise.machines[0]?.id ?? null,
        });
      }
      return sessions(tx).where({ id: sessionId }).firstOrThrow();
    });
    res.json(serializeSession(session));
  }),
);
// Remove only the session snapshot; its sets cascade, templates remain unchanged.
app.delete(
  "/api/workouts/:sessionId/exercises/:exerciseId",
  auth,
  asyncRoute(async (req, res) => {
    const sessionId = String(req.params.sessionId);
    const exerciseId = String(req.params.exerciseId);
    const uid = userId(req);
    const session = await db.transaction(async (tx) => {
      const owned = await tx.orm.public.WorkoutSession.where({
        id: sessionId,
        userId: uid,
        status: "active",
      })
        .forUpdate()
        .first();
      if (!owned)
        throw Object.assign(new Error("Active workout not found"), {
          status: 404,
        });
      const onlyIfEmpty = req.query.onlyIfEmpty === "true";
      if (onlyIfEmpty) {
        // A set insert takes a foreign-key lock on this row. Wait for it first
        // so the separate DELETE sees its commit in a fresh READ COMMITTED snapshot.
        await tx.orm.public.WorkoutExercise.where({ id: exerciseId, sessionId })
          .forUpdate()
          .first();
      }
      // A retry after a lost response must return the current owned session.
      await tx.orm.public.WorkoutExercise.where({ id: exerciseId, sessionId })
        .with((q) => onlyIfEmpty && q.where((e) => e.sets.none()))
        .deleteAll();
      return sessions(tx).where({ id: sessionId }).firstOrThrow();
    });
    res.json(serializeSession(session));
  }),
);
app.post(
  "/api/workouts/:sessionId/sets",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        workoutExerciseId: z.string(),
        setNumber: z.number().int().positive(),
        weight: z.number().nonnegative().max(1000),
        reps: z.number().int().positive().max(100),
        rir: z.number().int().min(0).max(4).nullable().optional(),
        clientMutationId: z.string().uuid(),
      })
      .parse(req.body);
    const weight = new BigNumber(body.weight);
    const rir = body.rir ?? null;
    const saveSet = () =>
      db.transaction(async (tx) => {
        const ownedExercise = tx.orm.public.WorkoutExercise.where({
          id: body.workoutExerciseId,
          sessionId: req.params.sessionId,
        })
          .where((r) =>
            r.session.some({ userId: userId(req), status: "active" }),
          );
        // Prisma row locks cannot be combined with a relation include.
        await ownedExercise.forUpdate().firstOrThrow();
        const ex = await ownedExercise.include("session").firstOrThrow();
        const existing =
          (await tx.orm.public.WorkoutSet.where({
            clientMutationId: body.clientMutationId,
          }).first()) ??
          (await tx.orm.public.WorkoutSet.where({
            workoutExerciseId: ex.id,
            setNumber: body.setNumber,
          }).first());
        if (existing) {
          if (
            existing.workoutExerciseId !== ex.id ||
            existing.setNumber !== body.setNumber ||
            !existing.weight.isEqualTo(weight) ||
            existing.reps !== body.reps ||
            (existing.rir ?? null) !== rir
          ) {
            throw Object.assign(
              new Error(
                "A set with different values already exists for this set number or mutation ID",
              ),
              { status: 409 },
            );
          }
          // Keep the original mutation ID and avoid replaying old last-set values.
          return existing;
        }
        if (usesXpressLevels(ex.exerciseId, ex.measurementUnit) && !validXpressLevel(body.weight))
          throw Object.assign(new Error("Invalid BodyCraft level"), { status: 400 });
        const set = await tx.orm.public.WorkoutSet.create({
          workoutExerciseId: ex.id,
          setNumber: body.setNumber,
          weight,
          reps: body.reps,
          rir,
          clientMutationId: body.clientMutationId,
        });
        await required(
          tx.orm.public.WorkoutExercise.where({ id: ex.id }).updateFirst({
            lastWeight: weight,
            lastReps: body.reps,
            lastRir: rir,
          }),
        );
        await tx.orm.public.WorkoutTemplateExercise.where({
          templateId: ex.session.templateId,
          exerciseId: ex.exerciseId,
        }).updateAll({ lastWeight: weight, lastReps: body.reps, lastRir: rir });
        return set;
      });
    let set;
    try {
      set = await saveSet();
    } catch (error) {
      if (!(
        error instanceof Error &&
        "sqlState" in error &&
        error.sqlState === "23505"
      ))
        throw error;
      // A concurrent insert can win either unique key. PostgreSQL aborts the
      // failed transaction, so reconcile in a fresh transaction with auth checks.
      set = await saveSet();
    }
    res.status(201).json({ ...set, weight: num(set.weight) });
  }),
);
app.patch(
  "/api/workouts/:sessionId/exercises/:exerciseId/settings",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        plannedSets: z.number().int().min(1).max(20),
        restSeconds: z.number().int().min(30).max(600),
        increment: z.number().positive().max(100),
        measurementUnit: z.enum(["kg", "units"]),
        customName: z
          .string()
          .trim()
          .max(80)
          .transform((value) => value || null),
        notes: z
          .string()
          .trim()
          .max(1000)
          .transform((value) => value || null)
          .optional(),
      })
      .parse(req.body);
    const exercise = await db.transaction(async (tx) => {
      const ownedExercise = tx.orm.public.WorkoutExercise.where({
        id: req.params.exerciseId,
        sessionId: req.params.sessionId,
      })
        .where((r) => r.session.some({ userId: userId(req), status: "active" }));
      // Prisma row locks cannot be combined with a relation include.
      await ownedExercise.forUpdate().firstOrThrow();
      const exercise = await ownedExercise.include("session").firstOrThrow();
      const switchLoad = isXpress(exercise.exerciseId) && exercise.measurementUnit !== body.measurementUnit;
      if (switchLoad && await tx.orm.public.WorkoutSet.where({ workoutExerciseId: exercise.id }).first())
        throw Object.assign(new Error("Cannot change the load unit of logged sets"), { status: 409 });
      if (usesXpressLevels(exercise.exerciseId, body.measurementUnit)) body.increment = 1;
      await required(
        tx.orm.public.WorkoutExercise.where({ id: exercise.id }).updateFirst({
          ...body,
          ...(switchLoad ? { lastWeight: null } : {}),
          increment: decimal(body.increment),
        }),
      );
      await tx.orm.public.WorkoutTemplateExercise.where({
        templateId: exercise.session.templateId,
        exerciseId: exercise.exerciseId,
      }).updateAll({
        sets: body.plannedSets,
        restSeconds: body.restSeconds,
        increment: new BigNumber(body.increment),
        measurementUnit: body.measurementUnit,
        customName: body.customName,
        ...(body.notes === undefined ? {} : { notes: body.notes }),
      });
      return exercise;
    });
    const session = await sessions(db)
      .where({ id: exercise.sessionId })
      .firstOrThrow();
    res.json(serializeSession(session));
  }),
);
app.delete(
  "/api/workouts/:sessionId/sets/:setId",
  auth,
  asyncRoute(async (req, res) => {
    await required(
      db.orm.public.WorkoutSet.where({ id: req.params.setId })
        .where((r) =>
          r.workoutExercise.some((e) =>
            and(
              e.sessionId.eq(req.params.sessionId),
              e.session.some({ userId: userId(req), status: "active" }),
            ),
          ),
        )
        .deleteFirst(),
    );
    res.status(204).end();
  }),
);
app.post(
  "/api/workouts/:id/finish",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({ notes: z.string().max(1000).optional() })
      .parse(req.body);
    const s = await required(
      sessions(db)
        .where({ id: req.params.id, userId: userId(req), status: "active" })
        .updateFirst({
          status: "completed",
          finishedAt: new Date(),
          ...(body.notes !== undefined && { notes: body.notes }),
        }),
    );
    res.json(serializeSession(s));
  }),
);
app.post(
  "/api/workouts/:id/resume",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        timezoneOffsetMinutes: z.number().int().min(-840).max(840),
      })
      .parse(req.body);
    const [year, month, day] = body.localDate.split("-").map(Number);
    const start = new Date(
      Date.UTC(year, month - 1, day) + body.timezoneOffsetMinutes * 60_000,
    );
    const end = new Date(start.getTime() + 24 * 60 * 60_000);
    const session = await db.orm.public.WorkoutSession.where({
      id: req.params.id,
      userId: userId(req),
      status: "completed",
    })
      .where((r) => r.finishedAt.gte(start))
      .where((r) => r.finishedAt.lt(end))
      .firstOrThrow();
    const active = await db.orm.public.WorkoutSession.where({
      userId: userId(req),
      status: "active",
    }).first();
    if (active)
      throw Object.assign(new Error("An active workout already exists"), {
        status: 409,
      });
    const resumed = await required(
      sessions(db)
        .where({ id: session.id })
        .updateFirst({ status: "active", finishedAt: null }),
    );
    res.json(serializeSession(resumed));
  }),
);
app.delete(
  "/api/workouts/:id/active",
  auth,
  asyncRoute(async (req, res) => {
    await required(
      db.orm.public.WorkoutSession.where({
        id: req.params.id,
        userId: userId(req),
        status: "active",
      }).deleteFirst(),
    );
    res.status(204).end();
  }),
);
app.delete(
  "/api/workouts/:id",
  auth,
  asyncRoute(async (req, res) => {
    await required(
      db.orm.public.WorkoutSession.where({
        id: req.params.id,
        userId: userId(req),
        status: "completed",
      }).deleteFirst(),
    );
    res.status(204).end();
  }),
);
app.patch(
  "/api/sets/:id",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        weight: z.number().nonnegative().max(1000),
        reps: z.number().int().positive().max(100),
        rir: z.number().int().min(0).max(4).nullable().optional(),
      })
      .parse(req.body);
    const set = await required(
      db.orm.public.WorkoutSet.where({ id: req.params.id })
        .where((r) =>
          r.workoutExercise.some((e) =>
            e.session.some({ userId: userId(req) }),
          ),
        )
        .updateFirst({
          weight: new BigNumber(body.weight),
          reps: body.reps,
          ...(body.rir !== undefined && { rir: body.rir }),
        }),
    );
    res.json({ ...set, weight: num(set.weight) });
  }),
);

app.get(
  "/api/history",
  auth,
  asyncRoute(async (req, res) => {
    const rows = await sessions(db)
      .where({ userId: userId(req), status: "completed" })
      .orderBy((r) => r.finishedAt.desc())
      .limit(100)
      .all();
    res.json(rows.map(serializeSession));
  }),
);
app.get(
  "/api/history/export",
  auth,
  asyncRoute(async (req, res) => {
    const rows = await db.orm.public.WorkoutSession.where({
      userId: userId(req),
      status: "completed",
    })
      .orderBy([(r) => r.finishedAt.desc(), (r) => r.id.desc()])
      .select("id", "startedAt", "finishedAt")
      .include("template", (q) => q.select("name"))
      .include("exercises", (q) =>
        q
          .where((r) => r.sets.some())
          .orderBy((r) => r.sortOrder.asc())
          .select("customName", "measurementUnit")
          .include("exercise", (q) => q.select("id", "nameEn"))
          .include("sets", (q) =>
            q
              .orderBy((r) => r.setNumber.asc())
              .select("setNumber", "weight", "reps", "rir", "completedAt"),
          ),
      )
      .all();
    res.set("Cache-Control", "no-store");
    res.json(
      rows.map((row) => ({
        ...exportWorkout(row),
        summary: sessionSummary(row),
      })),
    );
  }),
);
app.get(
  "/api/exercises",
  auth,
  asyncRoute(async (req, res) => {
    const items = await db.orm.public.Exercise.where({ archived: false })
      .orderBy((r) => r.nameEn.asc())
      .include("images", (q) => q.orderBy((r) => r.sortOrder.asc()))
      .include("machines", (q) =>
        q.where({ userId: userId(req), archived: false }),
      )
      .all();
    res.json(items.map(serializeExercise));
  }),
);
app.get(
  "/api/exercises/history",
  auth,
  asyncRoute(async (req, res) => {
    const rows = await db.orm.public.Exercise.where((e) =>
      e.workoutExercises.some((w) =>
        and(
          w.session.some({ userId: userId(req), status: "completed" }),
          w.sets.some(),
        ),
      ),
    )
      .include("images", (images) => images.orderBy((i) => i.sortOrder.asc()))
      .orderBy((e) => e.nameEn.asc())
      .all();
    res.json(rows.map(serializeExercise));
  }),
);
app.get(
  "/api/exercises/:id/progress",
  auth,
  asyncRoute(async (req, res) => {
    const rows = await db.orm.public.WorkoutExercise.where({
      exerciseId: req.params.id,
    })
      .where((r) =>
        r.session.some({ userId: userId(req), status: "completed" }),
      )
      .where((r) => r.sets.some())
      .orderBy((r) => r.session.finishedAt.asc())
      .include("sets")
      .include("session")
      .include("exercise")
      .all();
    res.json({
      exercise:
        rows[0]?.exercise ||
        (await db.orm.public.Exercise.where({
          id: req.params.id,
        }).firstOrThrow()),
      history: rows.map((r) => ({
        date: r.session.finishedAt,
        measurementUnit: r.measurementUnit,
        weight: Math.max(0, ...r.sets.map((s) => num(s.weight))),
        volume: volume(
          r.sets.map((s) => ({ weight: num(s.weight), reps: s.reps })),
        ),
        sets: r.sets.map((s) => ({ ...s, weight: num(s.weight) })),
      })),
    });
  }),
);

app.get(
  "/api/body-weight",
  auth,
  asyncRoute(async (req, res) => {
    const rows = await db.orm.public.BodyWeightEntry.where({
      userId: userId(req),
    })
      .orderBy((r) => r.date.asc())
      .all();
    res.json(rows.map((x) => ({ ...x, weight: num(x.weight) })));
  }),
);
app.post(
  "/api/body-weight",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        date: z.string(),
        weight: z.number().positive().max(500),
        notes: z.string().max(500).optional(),
      })
      .parse(req.body);
    const date = new Date(body.date + "T12:00:00Z");
    const row = await db.orm.public.BodyWeightEntry.upsert({
      conflictOn: ["userId", "date"],
      create: {
        userId: userId(req),
        date,
        weight: new BigNumber(body.weight),
        notes: body.notes ?? null,
      },
      update: {
        weight: new BigNumber(body.weight),
        ...(body.notes !== undefined && { notes: body.notes }),
      },
    });
    res.status(201).json({ ...row, weight: num(row.weight) });
  }),
);

app.post(
  "/api/nutrition/entries",
  auth,
  asyncRoute(async (req, res) => {
    const body = createEntrySchema.parse(req.body);
    const uid = userId(req);
    const save = () => createOrEditNutritionEntry(uid, body);
    const { entry, created } = body.analysisId
      ? await nutritionPhotoStore.exclusive(body.analysisId, save)
      : await save();
    res.status(created ? 201 : 200).json(serializeNutritionEntry(entry));
  }),
);

async function createOrEditNutritionEntry(
  uid: string,
  body: z.infer<typeof createEntrySchema>,
) {
  const occurredAt = new Date(body.occurredAt);
  validateNutritionDate(occurredAt);
  const full = sumNutrients(body.items);
  const scaled = scaleNutrients(full, body.consumedPercent);
  const photoManifest = body.analysisId
    ? await nutritionPhotoStore.requireOwned(body.analysisId, uid)
    : null;
  if (photoManifest) {
    // Older clients POST their edits using the analysis ID instead of PATCHing the entry.
    const linked = await db.orm.public.NutritionPhoto.where({
      storageKey: photoManifest.analysisId,
    })
      .select("entryId")
      .first();
    if (linked) {
      const entry = await editNutritionEntry(uid, linked.entryId, {
        ...body,
        occurredAt: photoManifest.occurredOn ? undefined : body.occurredAt,
      });
      return { entry, created: false };
    }
  }
  if (photoManifest?.status === "processing")
    throw Object.assign(new Error("nutrition_analysis_still_processing"), {
      status: 409,
    });
  if (photoManifest?.status === "completed" && !photoManifest.result)
    throw Object.assign(new Error("nutrition_analysis_result_missing"), {
      status: 409,
    });
  const thumbnailBytes = photoManifest?.thumbnailFile
    ? await nutritionPhotoStore.thumbnail(photoManifest.analysisId, uid)
    : null;
  const analysisResult = photoManifest?.result as any;
  const providerMetadata = photoManifest?.providerMetadata as any;
  const entry = await nutritionEntries(db).create({
    userId: uid,
    occurredAt,
    mealType: body.mealType ?? null,
    title: body.title ?? null,
    consumedPercent: decimal(body.consumedPercent),
    ...nutrientDatabaseFields(full, "full"),
    ...nutrientDatabaseFields(scaled),
    items: (q) => q.create(nutritionItems(body.items)),
    ...(photoManifest
      ? {
          photo: (q) =>
            q.create({
              storageKey: photoManifest.analysisId,
              thumbnailStorageKey: thumbnailBytes
                ? photoManifest.analysisId
                : null,
              mimeType: "image/jpeg",
              sizeBytes: thumbnailBytes?.byteLength ?? 0,
              sha256: thumbnailBytes
                ? createHash("sha256").update(thumbnailBytes).digest("hex")
                : null,
              originalDeletedAt: new Date(),
            }),
          analysis: (q) =>
            q.create({
              state: photoManifest.status,
              provider: providerMetadata?.provider ?? null,
              model: providerMetadata?.model ?? null,
              schemaVersion: providerMetadata?.schemaVersion ?? null,
              assumptions: analysisResult?.assumptions ?? null,
              uncertainty: analysisResult
                ? {
                    overallConfidence: analysisResult.overallConfidence,
                    alternatives: analysisResult.alternatives ?? [],
                    totals: analysisResult.totals ?? null,
                  }
                : null,
              analyzedAt:
                photoManifest.status === "completed" ? new Date() : null,
            }),
        }
      : {}),
  });
  if (photoManifest)
    await nutritionPhotoStore.finalize(photoManifest.analysisId, uid, entry.id);
  return { entry, created: true };
}

app.get(
  "/api/nutrition/entries/:id",
  auth,
  asyncRoute(async (req, res) => {
    const entry = await nutritionEntries(db)
      .where({ id: req.params.id, userId: userId(req) })
      .firstOrThrow();
    res.json(serializeNutritionEntry(entry));
  }),
);

app.patch(
  "/api/nutrition/entries/:id",
  auth,
  asyncRoute(async (req, res) => {
    const body = entryFieldsSchema
      .partial()
      .strict()
      .refine((value) => Object.keys(value).length > 0, "empty_entry_patch")
      .parse(req.body);
    const uid = userId(req);
    const { id } = req.params;
    const photo = await db.orm.public.NutritionPhoto.where({ entryId: id })
      .where((r) => r.entry.some({ userId: uid }))
      .select("storageKey")
      .first();
    const edit = () => editNutritionEntry(uid, id, body);
    const entry = photo
      ? await nutritionPhotoStore.exclusive(photo.storageKey, edit)
      : await edit();
    res.json(serializeNutritionEntry(entry));
  }),
);

async function editNutritionEntry(
  uid: string,
  id: string,
  body: Partial<z.infer<typeof entryFieldsSchema>>,
) {
  const existing = await db.orm.public.NutritionEntry.where({ id, userId: uid })
    .include("items")
    .include("photo")
    .firstOrThrow();
  const occurredAt = body.occurredAt
    ? new Date(body.occurredAt)
    : existing.occurredAt;
  validateNutritionDate(occurredAt);
  const items = body.items ?? existing.items.map(serializeNutritionItem);
  const full = sumNutrients(items);
  const consumedPercent = body.consumedPercent ?? num(existing.consumedPercent);
  const scaled = scaleNutrients(full, consumedPercent);
  const entry = await db.transaction(async (tx) => {
    if (existing.photo) {
      await tx.orm.public.NutritionClarification.where((r) =>
        r.analysis.some({ entryId: id }),
      ).deleteAndCount();
    }
    if (body.items) {
      await tx.orm.public.NutritionItem.where({
        entryId: existing.id,
      }).deleteAndCount();
    }
    return required(
      nutritionEntries(tx)
        .where({ id: existing.id, userId: uid })
        .updateFirst({
          occurredAt,
          ...(body.mealType !== undefined && { mealType: body.mealType }),
          ...(body.title !== undefined && { title: body.title }),
          consumedPercent: decimal(consumedPercent),
          ...nutrientDatabaseFields(full, "full"),
          ...nutrientDatabaseFields(scaled),
          ...(body.items && {
            items: (q) => q.create(nutritionItems(body.items!)),
          }),
        }),
    );
  });
  if (existing.photo)
    await nutritionPhotoStore.finalize(existing.photo.storageKey, uid, id);
  return entry;
}

app.delete(
  "/api/nutrition/entries/:id",
  auth,
  asyncRoute(async (req, res) => {
    const existing = await db.orm.public.NutritionEntry.where({
      id: req.params.id,
      userId: userId(req),
    })
      .include("photo")
      .firstOrThrow();
    await required(
      db.orm.public.NutritionEntry.where({ id: existing.id }).deleteFirst(),
    );
    if (existing.photo?.storageKey) {
      await nutritionPhotoStore
        .remove(existing.photo.storageKey, userId(req))
        .catch(() => undefined);
    }
    res.status(204).end();
  }),
);

app.get(
  "/api/nutrition/entries",
  auth,
  asyncRoute(async (req, res) => {
    const query = z
      .object({
        from: localDateSchema,
        to: localDateSchema,
        timezone: timeZoneSchema,
      })
      .strict()
      .parse(req.query);
    if (query.from > query.to)
      throw Object.assign(new Error("invalid_date_range"), { status: 400 });
    const start = localDateToUtc(query.from, query.timezone);
    const end = localDateToUtc(nextLocalDate(query.to), query.timezone);
    if (end.getTime() - start.getTime() > 367 * 24 * 60 * 60_000)
      throw Object.assign(new Error("date_range_too_large"), { status: 400 });
    const entries = await nutritionEntries(db)
      .where({ userId: userId(req) })
      .where((r) => r.occurredAt.gte(start))
      .where((r) => r.occurredAt.lt(end))
      .orderBy((r) => r.occurredAt.desc())
      .all();
    const days = new Map<string, any[]>();
    for (const entry of entries) {
      const key = localDateKey(entry.occurredAt, query.timezone);
      days.set(key, [...(days.get(key) ?? []), serializeNutritionEntry(entry)]);
    }
    res.json({
      from: query.from,
      to: query.to,
      timezone: query.timezone,
      days: [...days.entries()].map(([date, dayEntries]) => ({
        date,
        entries: dayEntries,
        totals: sumNutrients(dayEntries),
      })),
    });
  }),
);

app.get(
  "/api/nutrition/days/:date",
  auth,
  asyncRoute(async (req, res) => {
    const date = localDateSchema.parse(req.params.date);
    const { timezone } = z
      .object({ timezone: timeZoneSchema })
      .strict()
      .parse(req.query);
    const start = localDateToUtc(date, timezone);
    const end = localDateToUtc(nextLocalDate(date), timezone);
    const [entries, profile] = await Promise.all([
      nutritionEntries(db)
        .where({ userId: userId(req) })
        .where((r) => r.occurredAt.gte(start))
        .where((r) => r.occurredAt.lt(end))
        .orderBy((r) => r.occurredAt.asc())
        .all(),
      nutritionProfileResponse(userId(req)),
    ]);
    const serialized = entries.map(serializeNutritionEntry);
    const totals = sumNutrients(serialized);
    const target = profile.calculation.targetGrams;
    const proteinPercent = target
      ? Math.round((totals.proteinGrams / target) * 1000) / 10
      : null;
    res.json({
      date,
      timezone,
      entries: serialized,
      totals,
      proteinTargetGrams: target,
      proteinPercent,
      proteinRemainingGrams:
        target === null
          ? null
          : Math.max(0, Math.round((target - totals.proteinGrams) * 100) / 100),
      proteinExcessGrams:
        target === null
          ? null
          : Math.max(0, Math.round((totals.proteinGrams - target) * 100) / 100),
    });
  }),
);

app.use(
  "/api/nutrition/photos",
  nutritionPhotoAuth,
  createNutritionPhotoRouter({
    ownerId: userId,
    store: nutritionPhotoStore,
    ephemeral: (request: any) => request.auth?.guest === true,
    persistResult: persistAutomaticNutritionEntry,
  }),
);

const uploads = path.resolve(process.env.UPLOAD_DIR || "/app/uploads");
fs.mkdirSync(uploads, { recursive: true });
const stagingName = ".kir-fit-exercise-staging-v1";
const staging = path.join(uploads, stagingName);
fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
function checkStaging() {
  const dir = fs.lstatSync(staging);
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 ||
      dir.uid !== process.geteuid?.() || dir.dev !== fs.statSync(uploads).dev)
    throw new Error("Unsafe exercise upload staging directory");
}
checkStaging();

app.post(
  "/api/exercises/:id/images",
  auth,
  asyncRoute(async (req, res) => {
    checkStaging();
    const pending = await fs.promises.mkdtemp(path.join(staging, "upload-"));
    try {
      if (req.aborted || req.destroyed) throw new Error("Upload interrupted");
      const receive = multer({
        dest: pending,
        limits: { fileSize: 5 * 1024 * 1024 },
        fileFilter: (_r, f, cb) =>
          cb(null, ["image/jpeg", "image/png", "image/webp"].includes(f.mimetype)),
      }).single("image");
      await new Promise<void>((resolve, reject) => {
        receive(req, res, (error) => error ? reject(error) : resolve());
      });
      if (!req.file)
        return res.status(400).json({ error: "Valid image required" });
      const ex = await db.orm.public.Exercise.where({
        id: req.params.id,
      }).firstOrThrow();
      const count = await db.orm.public.ExerciseImage.where({ exerciseId: ex.id })
        .aggregate((a) => ({ total: a.count() }))
        .then((r) => r.total);
      const caption = String(req.body.caption || "");
      const filename = crypto.randomUUID() + path.extname(req.file.originalname).toLowerCase();
      const target = path.join(uploads, filename);
      const staged = await fs.promises.lstat(req.file.path);
      if (!staged.isFile() || staged.size !== req.file.size || req.aborted)
        throw new Error("Invalid staged exercise image");
      if (fs.lstatSync(target, { throwIfNoEntry: false }))
        throw new Error("Exercise image already exists");
      await fs.promises.rename(req.file.path, target);
      // A rejected create can still have committed. Never unlink the public path.
      const row = await db.orm.public.ExerciseImage.create({
        exerciseId: ex.id,
        path: "/uploads/" + filename,
        caption,
        sortOrder: count,
      });
      res.status(201).json(row);
    } finally {
      await fs.promises.rm(pending, { recursive: true, force: true });
    }
  }),
);
app.patch(
  "/api/exercises/:id",
  auth,
  asyncRoute(async (req, res) => {
    const body = z
      .object({
        nameEn: z.string().min(1).optional(),
        nameDe: z.string().min(1).optional(),
        userNotes: z.string().nullable().optional(),
        defaultSets: z.number().int().min(1).max(10).optional(),
        minReps: z.number().int().min(1).optional(),
        maxReps: z.number().int().max(100).optional(),
        defaultRestSeconds: z.number().int().min(30).max(600).optional(),
        defaultIncrement: z.number().positive().optional(),
        archived: z.boolean().optional(),
      })
      .parse(req.body);
    const { defaultIncrement, ...patch } = body;
    const row = await required(
      db.orm.public.Exercise.where({ id: req.params.id }).updateFirst({
        ...patch,
        ...(defaultIncrement !== undefined && {
          defaultIncrement: decimal(defaultIncrement),
        }),
      }),
    );
    res.json(serializeExercise(row));
  }),
);

app.use(`/uploads/${stagingName}`, (_req, res) => res.sendStatus(404));
app.use(
  "/uploads",
  express.static(uploads, { maxAge: "1d", dotfiles: "deny" }),
);
const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, "../../web/dist");
app.use(
  express.static(publicDir, {
    maxAge: "1h",
    setHeaders: (res, filePath) => {
      const fileName = path.basename(filePath);
      if (
        fileName === "index.html" ||
        fileName === "sw.js" ||
        fileName === "manifest.webmanifest"
      ) {
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
    },
  }),
);
app.get("/{*splat}", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  return res.sendFile(path.join(publicDir, "index.html"));
});
app.use((err: any, _req: any, res: any, _next: any) => {
  _req.log?.error(err);
  if (err instanceof z.ZodError)
    return res
      .status(400)
      .json({ error: "Invalid input", details: err.issues });
  if (err.code === "RUNTIME.NO_ROWS")
    return res.status(404).json({ error: "Not found" });
  if (err.status) return res.status(err.status).json({ error: err.message });
  res.status(500).json({ error: "Unexpected server error" });
});
const port = Number(process.env.PORT || 3000);
const server =
  process.env.NODE_ENV === "test"
    ? null
    : app.listen(port, () => console.log(`kir-fit listening on ${port}`));
const stop = async () => {
  server?.close();
  await db.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

export { app, db };

function validateEffectiveNutritionSettings(current: any, patch: any) {
  const mode = patch.proteinTargetMode ?? current.proteinTargetMode;
  const manual =
    patch.manualProteinTargetGrams === undefined
      ? current.manualProteinTargetGrams
      : patch.manualProteinTargetGrams;
  if (mode === "manual" && manual === null)
    throw Object.assign(new Error("manual_protein_target_required"), {
      status: 400,
    });
}

async function nutritionProfileResponse(uid: string, suppliedUser?: any) {
  const [user, latestWeight] = await Promise.all([
    suppliedUser
      ? Promise.resolve(suppliedUser)
      : db.orm.public.User.where({ id: uid }).firstOrThrow(),
    db.orm.public.BodyWeightEntry.where({ userId: uid })
      .orderBy([(r) => r.date.desc(), (r) => r.id.desc()])
      .first(),
  ]);
  const proteinTargetMode = user.proteinTargetMode as ProteinTargetMode;
  const calculation = calculateProteinTarget({
    heightCm: user.heightCm,
    currentWeightKg: latestWeight ? num(latestWeight.weight) : null,
    startingWeightKg:
      user.startingWeightKg === null ? null : num(user.startingWeightKg),
    goalWeightKg: user.goalWeightKg === null ? null : num(user.goalWeightKg),
    mode: proteinTargetMode,
    manualProteinTargetGrams: user.manualProteinTargetGrams,
  });
  return {
    heightCm: user.heightCm,
    startingWeightKg:
      user.startingWeightKg === null ? null : num(user.startingWeightKg),
    goalWeightKg: user.goalWeightKg === null ? null : num(user.goalWeightKg),
    proteinTargetMode,
    manualProteinTargetGrams: user.manualProteinTargetGrams,
    calculation,
    disclaimer: {
      code: "nutrition_estimate_not_medical_advice",
      clinicianReviewCode: "protein_restriction_or_kidney_disease_review",
    },
  };
}

function validateNutritionDate(date: Date) {
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() < 2000 ||
    date.getUTCFullYear() > 2100
  )
    throw Object.assign(new Error("invalid_nutrition_date"), { status: 400 });
}

type DatabaseNutrients = {
  calories: BigNumber;
  proteinGrams: BigNumber;
  fatGrams: BigNumber;
  carbsGrams: BigNumber;
  fiberGrams: BigNumber;
};
type FullDatabaseNutrients = {
  fullCalories: BigNumber;
  fullProteinGrams: BigNumber;
  fullFatGrams: BigNumber;
  fullCarbsGrams: BigNumber;
  fullFiberGrams: BigNumber;
};
function nutrientDatabaseFields(nutrients: Nutrients): DatabaseNutrients;
function nutrientDatabaseFields(
  nutrients: Nutrients,
  prefix: "full",
): FullDatabaseNutrients;
function nutrientDatabaseFields(
  nutrients: Nutrients,
  prefix: "" | "full" = "",
): DatabaseNutrients | FullDatabaseNutrients {
  const field = (name: string) =>
    prefix ? `${prefix}${name[0].toUpperCase()}${name.slice(1)}` : name;
  return {
    [field("calories")]: decimal(nutrients.calories),
    [field("proteinGrams")]: decimal(nutrients.proteinGrams),
    [field("fatGrams")]: decimal(nutrients.fatGrams),
    [field("carbsGrams")]: decimal(nutrients.carbsGrams),
    [field("fiberGrams")]: decimal(nutrients.fiberGrams),
  } as DatabaseNutrients | FullDatabaseNutrients;
}

function nutritionItems(items: z.infer<typeof nutritionItemSchema>[]) {
  return items.map((item, sortOrder) => ({
    name: item.name,
    amountGrams: item.amountGrams == null ? null : decimal(item.amountGrams),
    ...nutrientDatabaseFields(item),
    sortOrder,
  }));
}

function serializeNutritionItem(item: any) {
  return {
    ...(item.id ? { id: item.id } : {}),
    name: item.name,
    amountGrams:
      item.amountGrams === undefined || item.amountGrams === null
        ? null
        : num(item.amountGrams),
    calories: num(item.calories),
    proteinGrams: num(item.proteinGrams),
    fatGrams: num(item.fatGrams),
    carbsGrams: num(item.carbsGrams),
    fiberGrams: num(item.fiberGrams),
    ...(item.sortOrder === undefined ? {} : { sortOrder: item.sortOrder }),
  };
}

function analysisDate(input: AutomaticNutritionInput) {
  const created = new Date(input.createdAt);
  const timezone = input.timezone || "UTC";
  if (!input.occurredOn || localDateKey(created, timezone) === input.occurredOn)
    return created;
  // Anchor backdated meals well inside the selected local day, including DST changes.
  return new Date(
    localDateToUtc(input.occurredOn, timezone).getTime() + 12 * 60 * 60_000,
  );
}

export async function persistAutomaticNutritionEntry(
  input: AutomaticNutritionInput,
) {
  if (input.ownerId.startsWith("guest-")) return undefined;
  const items = input.analysis.foods.map((food) => ({
    name: food.name.slice(0, 120),
    amountGrams: food.portion.estimatedGrams,
    calories: food.calories.estimate,
    proteinGrams: food.proteinGrams.estimate,
    fatGrams: food.fatGrams.estimate,
    carbsGrams: food.carbsGrams.estimate,
    fiberGrams: food.fiberGrams.estimate,
  }));
  const full = sumNutrients(items);
  const questions = input.analysis.clarificationQuestions.map((question) => ({
    questionKey: question.id,
    question: question.question,
    options: question.options,
    required: false,
  }));
  const analysisFields = {
    state: "completed",
    provider:
      typeof input.metadata.provider === "string"
        ? input.metadata.provider
        : null,
    model:
      typeof input.metadata.model === "string" ? input.metadata.model : null,
    schemaVersion:
      typeof input.metadata.schemaVersion === "string"
        ? input.metadata.schemaVersion
        : null,
    assumptions: input.analysis.assumptions,
    uncertainty: {
      overallConfidence: input.analysis.overallConfidence,
      alternatives: input.analysis.alternatives,
      totals: input.analysis.totals,
    },
    analyzedAt: new Date(),
  };
  const fields = {
    title: input.analysis.summary.slice(0, 160),
    ...nutrientDatabaseFields(full, "full"),
  };
  const rows = nutritionItems(items);
  const linkedPhoto = await db.orm.public.NutritionPhoto.where({
    storageKey: input.analysisId,
  })
    .where((r) => r.entry.some({ userId: input.ownerId }))
    .include("entry", (q) => q.select("id", "consumedPercent"))
    .first();
  if (linkedPhoto?.entry) {
    const { id, consumedPercent } = linkedPhoto.entry;
    // A replay of the first estimate must never reset a refined or edited meal.
    if (!input.metadata.clarificationRound) return id;
    await db.transaction(async (tx) => {
      await required(
        tx.orm.public.NutritionEntry.where({
          id,
          userId: input.ownerId,
        }).updateFirst({
          ...fields,
          ...nutrientDatabaseFields(scaleNutrients(full, num(consumedPercent))),
        }),
      );
      await tx.orm.public.NutritionItem.where({ entryId: id }).deleteAll();
      await tx.orm.public.NutritionItem.createAll(
        rows.map((row) => ({ ...row, entryId: id })),
      );
      const analysis = await required(
        tx.orm.public.NutritionAnalysis.where({ entryId: id }).updateFirst(
          analysisFields,
        ),
      );
      await tx.orm.public.NutritionClarification.where({
        analysisId: analysis.id,
      }).deleteAll();
    });
    return id;
  }
  if (input.entryId) throw new Error("nutrition_entry_no_longer_linked");

  const thumbnailBytes = await input.thumbnail?.();
  const entry = await db.orm.public.NutritionEntry.create({
    userId: input.ownerId,
    occurredAt: analysisDate(input),
    mealType: "snack",
    ...fields,
    items: (q) => q.create(rows),
    consumedPercent: decimal(100),
    ...nutrientDatabaseFields(full),
    photo: (q) =>
      q.create({
        storageKey: input.analysisId,
        thumbnailStorageKey: thumbnailBytes ? input.analysisId : null,
        mimeType: "image/jpeg",
        sizeBytes: thumbnailBytes?.byteLength ?? 0,
        sha256: thumbnailBytes
          ? createHash("sha256").update(thumbnailBytes).digest("hex")
          : null,
        originalDeletedAt: new Date(),
      }),
    analysis: (q) =>
      q.create({
        ...analysisFields,
        clarifications: (c) => c.create(questions),
      }),
  });
  return entry.id;
}

function serializeNutritionEntry(entry: any) {
  return {
    id: entry.id,
    occurredAt: entry.occurredAt,
    mealType: entry.mealType,
    title: entry.title,
    consumedPercent: num(entry.consumedPercent),
    fullCalories: num(entry.fullCalories),
    fullProteinGrams: num(entry.fullProteinGrams),
    fullFatGrams: num(entry.fullFatGrams),
    fullCarbsGrams: num(entry.fullCarbsGrams),
    fullFiberGrams: num(entry.fullFiberGrams),
    calories: num(entry.calories),
    proteinGrams: num(entry.proteinGrams),
    fatGrams: num(entry.fatGrams),
    carbsGrams: num(entry.carbsGrams),
    fiberGrams: num(entry.fiberGrams),
    items: entry.items?.map(serializeNutritionItem) ?? [],
    photo: entry.photo
      ? {
          id: entry.photo.id,
          analysisId: entry.photo.storageKey,
          thumbnailUrl: entry.photo.thumbnailStorageKey
            ? `/api/nutrition/photos/${entry.photo.storageKey}/thumbnail`
            : null,
          mimeType: entry.photo.mimeType,
          sizeBytes: entry.photo.sizeBytes,
          width: entry.photo.width,
          height: entry.photo.height,
          originalDeletedAt: entry.photo.originalDeletedAt,
          createdAt: entry.photo.createdAt,
        }
      : null,
    analysis: entry.analysis ?? null,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}
function serializeExercise(e: any) {
  return {
    ...e,
    defaultIncrement:
      e.defaultIncrement === undefined ? undefined : num(e.defaultIncrement),
    machines: e.machines?.map((m: any) => ({
      ...m,
      weightIncrement:
        m.weightIncrement === null ? null : num(m.weightIncrement),
      availableWeights: m.availableWeights.map(num),
    })),
  };
}
function serializeSession(s: any) {
  return {
    ...s,
    summary: sessionSummary(s),
    exercises: s.exercises.map((e: any) => ({
      ...e,
      increment: num(e.increment),
      lastWeight: e.lastWeight === null ? null : num(e.lastWeight),
      exercise: serializeExercise(e.exercise),
      sets: e.sets.map((x: any) => ({ ...x, weight: num(x.weight) })),
      suggestIncrease: shouldSuggestIncrease(e.sets, e.plannedSets, e.maxReps),
    })),
  };
}
function sessionSummary(s: any) {
  const sets = s.exercises.flatMap((e: any) => e.sets);
  return {
    durationMinutes: s.finishedAt
      ? Math.max(
          1,
          Math.round(
            (new Date(s.finishedAt).getTime() -
              new Date(s.startedAt).getTime()) /
              60000,
          ),
        )
      : null,
    exerciseCount: s.exercises.filter((e: any) => e.sets.length).length,
    setCount: sets.length,
    volume: volume(
      sets.map((x: any) => ({ weight: num(x.weight), reps: x.reps })),
    ),
  };
}
function authResponse(user: any) {
  return {
    token: jwt.sign({ sub: user.id, name: user.displayName }, secret!, {
      expiresIn: "30d",
    }),
    user: { name: user.displayName, email: user.email },
  };
}
async function consumePasskeyChallenge(id: string, purpose: string) {
  const ceremony = await db.orm.public.PasskeyChallenge.where({ id }).first();
  if (
    !ceremony ||
    ceremony.purpose !== purpose ||
    ceremony.expiresAt.getTime() < Date.now()
  )
    throw Object.assign(new Error("Invalid or expired passkey challenge"), {
      status: 400,
    });
  const consumed = await db.orm.public.PasskeyChallenge.where({
    id,
    purpose,
  }).deleteAndCount();
  if (consumed !== 1)
    throw Object.assign(new Error("Passkey challenge was already used"), {
      status: 400,
    });
  return ceremony;
}
async function provisionStarterProgram(uid: string) {
  const exercises = await db.orm.public.Exercise.where({ archived: false })
    .where((r) => r.id.in(starterExerciseIds))
    .orderBy((r) => r.createdAt.asc())
    .all();
  const program = await db.orm.public.WorkoutProgram.create({
    userId: uid,
    name: "Full Body 3× weekly",
    active: true,
    preferredWeekdays: [3, 5, 0],
  });
  const template = await db.orm.public.WorkoutTemplate.create({
    programId: program.id,
    name: "Default",
    exercises: (q) =>
      q.create(
        exercises.map((e, i) => ({
          exerciseId: e.id,
          sortOrder: i + 1,
          sets: e.defaultSets,
          minReps: e.minReps,
          maxReps: e.maxReps,
          restSeconds: e.defaultRestSeconds,
          increment: e.defaultIncrement,
        })),
      ),
  });
  await db.orm.public.WorkoutDayAssignment.createAll(
    [3, 5, 0].map((weekday) => ({
      programId: program.id,
      weekday,
      templateId: template.id,
    })),
  );
}
