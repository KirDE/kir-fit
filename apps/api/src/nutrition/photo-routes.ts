import express from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { z } from "zod";
import {
  FoodImageError,
  hashIdempotency,
  MAX_FOOD_PHOTO_BYTES,
  PrivateFoodPhotoStore,
  type PrivatePhotoManifest,
} from "./food-image.js";
import {
  createMealAnalysisProviderFromEnvironment,
  type MealAnalysis,
  MealAnalysisProvider,
  MealAnalysisProviderError,
} from "./meal-analysis.js";
import { writeNutritionAnalysisLog } from "./analysis-log.js";

type NutritionPhotoRouterOptions = {
  ownerId: (request: express.Request) => string;
  store?: PrivateFoodPhotoStore;
  provider?: MealAnalysisProvider;
  ephemeral?: (request: express.Request) => boolean;
  persistResult?: (input: AutomaticNutritionInput) => Promise<string | undefined>;
};

export type AutomaticNutritionInput = {
  ownerId: string;
  analysisId: string;
  entryId?: string;
  createdAt: string;
  occurredOn?: string;
  timezone?: string;
  analysis: MealAnalysis;
  metadata: Record<string, unknown>;
  thumbnail?: () => Promise<Buffer>;
};

const occurredOnSchema = z.iso.date().refine((date) =>
  date >= "2000-01-01" && date <= "2100-12-31").optional();

function requestTimezone(request: express.Request) {
  const timezone = request.header("X-Kirfit-Timezone");
  if (!timezone) return "UTC";
  try {
    return new Intl.DateTimeFormat("en", { timeZone: timezone }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

const idempotencyKeyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export function createNutritionPhotoRouter(options: NutritionPhotoRouterOptions) {
  const router = express.Router();
  const store = options.store || new PrivateFoodPhotoStore();
  const provider = options.provider || createMealAnalysisProviderFromEnvironment();
  const locked = (handler: (request: express.Request, response: express.Response) => Promise<unknown>) =>
    asyncHandler((request, response) => {
      const key = request.params.analysisId
        ? firstParam(request.params.analysisId)
        : hashIdempotency(options.ownerId(request), request.header("Idempotency-Key") || "");
      return store.exclusive(key, () => handler(request, response));
    });
  const memoryUpload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fileSize: MAX_FOOD_PHOTO_BYTES },
  });
  const analysisLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: Number(process.env.NUTRITION_AI_RATE_LIMIT || 10),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipFailedRequests: true,
    message: {
      status: "manual_required",
      reasonCode: "rate_limited",
      message: "Photo analysis limit reached; enter the meal manually or try later",
      manualEntryAvailable: true,
    },
  });
  const identityLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: Number(process.env.NUTRITION_AI_RATE_LIMIT || 10),
    keyGenerator: (request) => options.ownerId(request),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipFailedRequests: true,
    message: {
      status: "manual_required",
      reasonCode: "rate_limited",
      message: "Photo analysis limit reached; enter the meal manually or try later",
      manualEntryAvailable: true,
    },
  });

  void store.cleanupExpired().catch(() => undefined);
  const cleanupTimer = setInterval(
    () => void store.cleanupExpired().catch(() => undefined),
    60 * 60_000,
  );
  cleanupTimer.unref();

  const inFlight = new Map<string, Promise<void>>();
  const launch = (manifest: PrivatePhotoManifest) => {
    const { analysisId, ownerId } = manifest;
    if (!manifest.pendingTask) return;
    const running = inFlight.get(analysisId);
    if (running) {
      // A retry or clarification can be queued while the previous task is
      // still cleaning up its files. Re-read it after cleanup, never replay a snapshot.
      void running.then(async () => {
        const current = await store.requireOwned(analysisId, ownerId);
        if (current.pendingTask && !inFlight.has(analysisId)) launch(current);
      }).catch(() => undefined);
      return;
    }
    const operation = runPendingTask(manifest, store, provider, options.persistResult)
      .catch((error) => {
        console.error(JSON.stringify({
          event: "nutrition_analysis_job_failed",
          analysisId: manifest.analysisId,
          error: error instanceof Error ? error.message : String(error),
        }));
      })
      .finally(() => inFlight.delete(analysisId));
    inFlight.set(analysisId, operation);
  };

  void store.listPending().then((jobs) => jobs.forEach(launch)).catch(() => undefined);

  router.get(
    "/",
    asyncHandler(async (request, response) => {
      const jobs = await store.listByOwner(options.ownerId(request));
      jobs.filter((job) => job.pendingTask?.kind === "persist").forEach(launch);
      response.json(jobs.map(publicManifest));
    }),
  );

  router.get(
    "/:analysisId/status",
    asyncHandler(async (request, response) => {
      const manifest = await store.requireOwned(
        firstParam(request.params.analysisId),
        options.ownerId(request),
      );
      if (manifest.pendingTask?.kind === "persist") launch(manifest);
      response.status(manifest.status === "processing" ? 202 : 200).json(
        publicManifest(manifest),
      );
    }),
  );

  router.post(
    "/analyze",
    analysisLimit,
    identityLimit,
    memoryUpload.single("image"),
    locked(async (request, response) => {
      const ownerId = options.ownerId(request);
      const ephemeral = options.ephemeral?.(request) ?? false;
      const language = requestLanguage(request);
      const idempotencyKey = request.header("Idempotency-Key") || "";
      if (!idempotencyKeyPattern.test(idempotencyKey))
        return response.status(400).json({
          error: "A valid Idempotency-Key header is required",
          code: "invalid_idempotency_key",
        });
      if (!request.file)
        return response.status(400).json({
          error: "A meal photo is required",
          code: "photo_required",
        });

      const existing = await store.findByIdempotencyKey(ownerId, idempotencyKey);
      if (existing) {
        if (existing.status === "processing") launch(existing);
        return response.status(existing.status === "processing" ? 202 : 200).json(
          publicManifest(existing),
        );
      }

      const occurredOn = occurredOnSchema.parse(
        request.body.occurredOn || undefined,
      );
      const manifest = await store.create(
        ownerId,
        idempotencyKey,
        request.file.buffer,
        undefined,
        occurredOn,
      );
      const queued = await store.update(manifest.analysisId, ownerId, {
        timezone: requestTimezone(request),
        pendingTask: {
          kind: "analyze",
          language,
          retainThumbnail: request.body.retainThumbnail !== "false" || ephemeral,
        },
      });
      launch(queued);
      return response.status(202).json(publicManifest(queued));
    }),
  );

  router.post(
    "/analyze-text",
    analysisLimit,
    identityLimit,
    express.json({ limit: "8kb" }),
    locked(async (request, response) => {
      const ownerId = options.ownerId(request);
      const idempotencyKey = request.header("Idempotency-Key") || "";
      if (!idempotencyKeyPattern.test(idempotencyKey))
        return response.status(400).json({
          error: "A valid Idempotency-Key header is required",
          code: "invalid_idempotency_key",
        });
      const { description, occurredOn } = z.strictObject({
        description: z.string().trim().min(2).max(500),
        occurredOn: occurredOnSchema,
      }).parse(request.body);
      if (!provider.analyzeText)
        return response.status(501).json({
          error: "Text meal analysis is not configured",
          code: "text_analysis_not_supported",
        });
      const existing = await store.findByIdempotencyKey(ownerId, idempotencyKey);
      if (existing) {
        if (existing.status === "processing") launch(existing);
        return response.status(existing.status === "processing" ? 202 : 200).json(
          publicManifest(existing),
        );
      }
      const manifest = await store.createText(
        ownerId,
        idempotencyKey,
        description,
        undefined,
        occurredOn,
      );
      const queued = await store.update(manifest.analysisId, ownerId, {
        timezone: requestTimezone(request),
        pendingTask: {
          kind: "analyze_text",
          language: requestLanguage(request),
          description,
        },
      });
      launch(queued);
      return response.status(202).json(publicManifest(queued));
    }),
  );

  router.post(
    "/analyze/:analysisId/retry",
    analysisLimit,
    identityLimit,
    express.json({ limit: "1kb" }),
    locked(async (request, response) => {
      const ownerId = options.ownerId(request);
      const analysisId = firstParam(request.params.analysisId);
      const manifest = await store.requireOwned(analysisId, ownerId);
      if (manifest.sourceKind !== "text" || !manifest.description)
        return response.status(409).json({
          error: "Only text analysis can be retried here",
          code: "retry_not_supported",
        });
      if (!provider.analyzeText)
        return response.status(501).json({
          error: "Text meal analysis is not configured",
          code: "text_analysis_not_supported",
        });
      if (manifest.status === "completed" || manifest.result || manifest.finalizedAt) return response.json(publicManifest(manifest));
      if (manifest.status === "processing") {
        launch(manifest);
        return response.status(202).json(publicManifest(manifest));
      }
      const queued = await store.update(analysisId, ownerId, {
        status: "processing",
        failureCode: undefined,
        failureMessage: undefined,
        retryable: undefined,
        pendingTask: {
          kind: "analyze_text",
          language: requestLanguage(request),
          description: manifest.description,
        },
      });
      launch(queued);
      return response.status(202).json(publicManifest(queued));
    }),
  );

  router.get(
    "/:analysisId/thumbnail",
    asyncHandler(async (request, response) => {
      const bytes = await store.thumbnail(
        firstParam(request.params.analysisId),
        options.ownerId(request),
      );
      response.set({
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, no-store",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
      });
      return response.send(bytes);
    }),
  );

  // The guest already has a durable local copy. Refinements need only
  // the trusted structured result, which keeps its original expiry.
  router.delete(
    "/:analysisId/thumbnail",
    locked(async (request, response) => {
      const analysisId = firstParam(request.params.analysisId);
      const ownerId = options.ownerId(request);
      const manifest = await store.requireOwned(analysisId, ownerId);
      if (!options.ephemeral?.(request) || manifest.entryId || !manifest.result)
        return response.status(409).json({ code: "guest_estimate_required" });
      await store.removeThumbnail(analysisId, ownerId);
      return response.status(204).end();
    }),
  );

  router.post(
    "/analyze/:analysisId/clarify",
    analysisLimit,
    identityLimit,
    express.json({ limit: "32kb" }),
    locked(async (request, response) => {
      const ownerId = options.ownerId(request);
      const analysisId = firstParam(request.params.analysisId);
      const idempotencyKey = request.header("Idempotency-Key") || "";
      if (!idempotencyKeyPattern.test(idempotencyKey))
        return response.status(400).json({
          error: "A valid Idempotency-Key header is required",
          code: "invalid_idempotency_key",
        });
      const { answers: rawAnswers } = z
        .strictObject({
          answers: z.record(z.string().max(64), z.string().trim().max(500)),
          // Accepted only for rolling UI compatibility. The trusted prior result
          // is always loaded from the owner-protected server manifest.
          priorAnalysis: z.unknown().optional(),
          clarificationRound: z.number().int().nonnegative().optional(),
        })
        .parse(request.body);
      if (Object.keys(rawAnswers).length > 12)
        return response.status(400).json({
          error: "No more than 12 clarification answers are allowed",
          code: "invalid_answers",
        });
      const answers = Object.fromEntries(
        Object.entries(rawAnswers)
          .map(([key, value]) => [key, value.trim()] as const)
          .filter(([, value]) => value.length > 0),
      );
      if (Object.keys(answers).length === 0)
        return response.status(400).json({
          error: "At least one clarification answer is required",
          code: "invalid_answers",
        });
      const manifest = await store.requireOwned(analysisId, ownerId);
      if (manifest.status === "processing")
        return response.status(202).json(publicManifest(manifest));
      const refinementHash = hashIdempotency(ownerId, idempotencyKey);
      if (manifest.refinementIdempotencyHash === refinementHash ||
          manifest.previousRefinementHashes?.includes(refinementHash))
        return response.json(publicManifest(manifest));
      if (manifest.finalizedAt)
        return response.status(409).json({ code: "clarification_closed" });
      if (!manifest.result)
        return response.status(409).json({
          error: "No completed analysis is available to clarify",
          code: "analysis_not_completed",
          manualEntryAvailable: true,
        });
      const freeTextOnly = Object.keys(answers).every((key) => key === "additional_context");
      const prior = manifest.result as MealAnalysis;
      if (!freeTextOnly && (!prior.clarificationQuestions?.length ||
          manifest.refinementIdempotencyHash || Number(manifest.providerMetadata?.clarificationRound ?? 0) > 0))
        return response.status(409).json({ code: "clarification_closed" });
      if (!provider.refine)
        return response.status(501).json({
          status: "manual_required",
          reasonCode: "clarification_not_supported",
          manualEntryAvailable: true,
        });

      const queued = await store.update(analysisId, ownerId, {
        status: "processing",
        failureCode: undefined,
        failureMessage: undefined,
        retryable: undefined,
        previousRefinementHashes: manifest.refinementIdempotencyHash
          ? [...(manifest.previousRefinementHashes || []), manifest.refinementIdempotencyHash]
          : manifest.previousRefinementHashes,
        pendingTask: {
          kind: "clarify",
          language: requestLanguage(request),
          answers,
          refinementIdempotencyHash: refinementHash,
        },
      });
      launch(queued);
      return response.status(202).json(publicManifest(queued));
    }),
  );

  router.delete(
    "/:analysisId",
    locked(async (request, response) => {
      const analysisId = firstParam(request.params.analysisId);
      const ownerId = options.ownerId(request);
      const manifest = await store.requireOwned(analysisId, ownerId);
      if (manifest.entryId)
        return response.status(409).json({ code: "delete_diary_entry", entryId: manifest.entryId });
      await store.remove(analysisId, ownerId);
      return response.status(204).end();
    }),
  );

  router.post(
    "/:analysisId/finalize",
    locked(async (request, response) => {
      const analysisId = firstParam(request.params.analysisId);
      const ownerId = options.ownerId(request);
      const manifest = await store.requireOwned(analysisId, ownerId);
      if (!manifest.entryId) return response.status(409).json({ code: "entry_required" });
      return response.json(publicManifest(await store.finalize(analysisId, ownerId, manifest.entryId)));
    }),
  );

  router.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE")
          return response.status(413).json({
            error: "Photo exceeds the 10 MB limit",
            code: "file_too_large",
          });
        return response.status(400).json({ error: "Invalid upload", code: error.code });
      }
      if (error instanceof FoodImageError)
        return response.status(error.status).json({ error: error.message, code: error.code });
      return next(error);
    },
  );

  return router;
}

async function runPendingTask(
  manifest: PrivatePhotoManifest,
  store: PrivateFoodPhotoStore,
  provider: MealAnalysisProvider,
  persistResult?: NutritionPhotoRouterOptions["persistResult"],
) {
  const task = manifest.pendingTask;
  if (!task) return;
  const { analysisId, ownerId } = manifest;
  if (task.kind === "persist") return store.exclusive(analysisId, async () => {
    const current = await store.requireOwned(analysisId, ownerId);
    if (current.pendingTask?.kind === "persist") await persistEstimate(current, store, persistResult);
  });
  const startedAt = Date.now();
  await writeNutritionAnalysisLog({
    event: "nutrition_analysis_started",
    analysisId: manifest.analysisId,
    task: task.kind,
    sourceKind: manifest.sourceKind || "photo",
  }).catch(() => undefined);
  try {
    const result = task.kind === "analyze"
      ? await provider.analyze(
          await store.analysisBytes(manifest.analysisId, manifest.ownerId),
          undefined,
          task.language,
        )
      : task.kind === "analyze_text"
        ? await provider.analyzeText!(
            task.description,
            undefined,
            task.language,
          )
      : await provider.refine!(
          manifest.result as MealAnalysis,
          task.answers,
          undefined,
          task.language,
        );
    const clarificationRound = task.kind === "clarify"
      ? Number(manifest.providerMetadata?.clarificationRound ?? 0) + 1
      : Number(manifest.providerMetadata?.clarificationRound ?? 0);
    const analysis = task.kind === "clarify"
      ? { ...result.analysis, clarificationQuestions: [] }
      : {
          ...result.analysis,
          clarificationQuestions: result.analysis.clarificationQuestions.map(
            (question) => ({ ...question, required: false }),
          ),
        };
    await store.exclusive(analysisId, async () => {
      const current = await store.requireOwned(analysisId, ownerId);
      if (current.finalizedAt) return; // A manual edit won while the provider was running.
      // Keep the result durable so a database retry never calls the provider twice.
      const ready = await store.update(analysisId, ownerId, {
        result: analysis,
        providerMetadata: { ...result.metadata, clarificationRound },
        failureCode: undefined,
        failureMessage: undefined,
        retryable: undefined,
        pendingTask: { kind: "persist" },
        refinementIdempotencyHash: task.kind === "clarify" ? task.refinementIdempotencyHash : undefined,
      });
      await persistEstimate(ready, store, persistResult);
    });
    await writeNutritionAnalysisLog({
      event: "nutrition_analysis_completed",
      analysisId: manifest.analysisId,
      task: task.kind,
      sourceKind: manifest.sourceKind || "photo",
      durationMs: Date.now() - startedAt,
      provider: result.metadata.provider,
      model: result.metadata.model,
      schemaVersion: result.metadata.schemaVersion,
      webSearchUsed: result.metadata.webSearchUsed || false,
    }).catch(() => undefined);
  } catch (error) {
    const providerError = error instanceof MealAnalysisProviderError;
    await store.exclusive(analysisId, async () => {
      const current = await store.requireOwned(analysisId, ownerId);
      if (current.finalizedAt || current.pendingTask?.kind === "persist") return;
      await store.update(analysisId, ownerId, {
        status: "manual_required",
        failureCode: providerError ? error.code : "internal_error",
        failureMessage: providerError
          ? error.message
          : "Meal analysis could not be completed; retry or enter it manually",
        retryable: providerError ? error.retryable : true,
        pendingTask: undefined,
        ...(task.kind === "clarify" ? {
          refinementIdempotencyHash: task.refinementIdempotencyHash,
          providerMetadata: {
            ...current.providerMetadata,
            clarificationRound: Number(current.providerMetadata?.clarificationRound ?? 0) + 1,
          },
          result: { ...current.result as MealAnalysis, clarificationQuestions: [] },
        } : {}),
      });
    });
    const failureEvent = {
      event: "nutrition_analysis_provider_failed",
      analysisId: manifest.analysisId,
      task: task.kind,
      sourceKind: manifest.sourceKind || "photo",
      durationMs: Date.now() - startedAt,
      failureCode: providerError ? error.code : "internal_error",
      retryable: providerError ? error.retryable : true,
      model: manifest.providerMetadata?.model,
      details: providerError ? error.details : undefined,
    };
    console.error(JSON.stringify(failureEvent));
    await writeNutritionAnalysisLog(failureEvent).catch((logError) => {
      console.error(JSON.stringify({
        event: "nutrition_analysis_log_failed",
        analysisId: manifest.analysisId,
        error: logError instanceof Error ? logError.message : String(logError),
      }));
    });
  } finally {
    if (task.kind === "analyze") {
      // The bounded derivative is deleted after the provider finishes. The
      // private thumbnail and manifest remain available for asynchronous review.
      await store.exclusive(analysisId, async () => {
        await store.removeAnalysisImage(analysisId, ownerId);
        if (!task.retainThumbnail) await store.removeThumbnail(analysisId, ownerId);
      }).catch(() => undefined);
    }
  }
}

async function persistEstimate(
  manifest: PrivatePhotoManifest,
  store: PrivateFoodPhotoStore,
  persistResult: NutritionPhotoRouterOptions["persistResult"],
) {
  const { ownerId, analysisId, createdAt, occurredOn, timezone } = manifest;
  const analysis = manifest.result as MealAnalysis;
  let entryId = manifest.entryId;
  if (persistResult) {
    try {
      entryId = await persistResult({
        ownerId, analysisId, entryId, createdAt, occurredOn, timezone, analysis,
        metadata: manifest.providerMetadata || {},
        thumbnail: manifest.thumbnailFile ? () => store.thumbnail(analysisId, ownerId) : undefined,
      });
    } catch (error) {
      console.error(JSON.stringify({
        event: "nutrition_analysis_entry_persist_failed",
        analysisId,
        error: error instanceof Error ? error.message : String(error),
      }));
      return;
    }
  }
  // Keep the result available for free-text corrections until a manual
  // edit finalizes it. Guest corrections never extend the original expiry.
  await store.update(analysisId, ownerId, {
    status: "completed",
    entryId,
    pendingTask: undefined,
    ...(entryId ? { expiresAt: "9999-12-31T23:59:59.999Z" } : {}),
    ...(ownerId.startsWith("guest-") ? { description: undefined } : {}),
  });
}

function publicManifest(manifest: {
  analysisId: string;
  entryId?: string;
  status: string;
  result?: unknown;
  providerMetadata?: Record<string, unknown>;
  failureCode?: string;
  failureMessage?: string;
  retryable?: boolean;
  createdAt?: string;
  occurredOn?: string;
  sourceKind?: "photo" | "text";
  description?: string;
  pendingTask?: unknown;
  finalizedAt?: string;
}) {
  return {
    analysisId: manifest.analysisId,
    entryId: manifest.entryId,
    status: manifest.status,
    createdAt: manifest.createdAt,
    occurredOn: manifest.occurredOn,
    sourceKind: manifest.sourceKind || "photo",
    description: manifest.description,
    analysis: manifest.result,
    result: manifest.result,
    failureCode: manifest.failureCode,
    message: manifest.failureMessage,
    retryable: manifest.retryable,
    manualEntryAvailable: manifest.status === "manual_required",
    metadata: manifest.providerMetadata,
    thumbnailUrl:
      "thumbnailFile" in manifest && manifest.thumbnailFile === null
        ? null
        : `/api/nutrition/photos/${manifest.analysisId}/thumbnail`,
  };
}

function asyncHandler(
  handler: (
    request: express.Request,
    response: express.Response,
    next: express.NextFunction,
  ) => unknown,
) {
  return (
    request: express.Request,
    response: express.Response,
    next: express.NextFunction,
  ) => Promise.resolve(handler(request, response, next)).catch(next);
}

function firstParam(value: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

function requestLanguage(request: express.Request): "en" | "de" | "ru" {
  const candidate = String(request.header("accept-language") || "en")
    .toLowerCase()
    .split(/[,-]/)[0];
  return candidate === "ru" || candidate === "de" ? candidate : "en";
}
