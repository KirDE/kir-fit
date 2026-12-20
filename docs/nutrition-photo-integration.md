# Nutrition photo integration contract (MVP)

The photo pipeline is integrated with `NutritionEntry`, `NutritionPhoto`,
`NutritionAnalysis` and the nutrition migration.

## HTTP contract

Authenticated routes use the existing Bearer middleware. Guest analysis uses an
opaque, validated `X-Kirfit-Device` identifier combined with the request IP for
rate limiting and isolation.

- `POST /api/nutrition/photos/analyze`
  - accepts multipart `image` and the selected local date `occurredOn` (YYYY-MM-DD)
  - uses the IANA zone from `X-Kirfit-Timezone` to place the meal on that day
  - required header: `Idempotency-Key` (8–128 safe characters; keep it stable for retries)
  - returns `202` with `analysisId`, `status=processing` and an owner-checked
    thumbnail URL as soon as the image has been normalized; provider processing
    continues in the background
  - `status=manual_required` includes `failureCode`, `retryable` and
    `manualEntryAvailable=true`
- `GET /api/nutrition/photos`
  - lists the owner's unfinalized photo jobs newest first
- `GET /api/nutrition/photos/:analysisId/status`
  - returns `202` while processing and `200` once completed or when manual
    review is required
- `GET /api/nutrition/photos/:analysisId/thumbnail`
  - returns JPEG only when the bearer user or opaque guest device owns the job
- `DELETE /api/nutrition/photos/:analysisId/thumbnail`
  - lets the owning guest remove the server thumbnail after the browser stores a local copy
  - preserves the structured result for corrections until the original expiry
- `DELETE /api/nutrition/photos/:analysisId`
  - removes an unlinked job and its thumbnail. For an account meal, delete the linked diary entry instead.
- `POST /api/nutrition/photos/analyze/:analysisId/clarify`
  - required new `Idempotency-Key` header
  - JSON: `{ "answers": { "question_id": "answer" }, "priorAnalysis": ... }`
  - ignores `priorAnalysis` and uses the owner-protected server result
  - accepts one optional batch of question answers. A request containing only
    a nonempty `additional_context` can correct any active estimate, including
    one with no questions or a previously corrected estimate.
  - queues the refinement and returns `202`. The client follows it through the
    list or status endpoint. The result has no further questions.
  - does not charge twice for a completed retry with the same idempotency key

## Diary entries

The first estimate counts towards calories and protein on the selected day.
The API returns the structured estimate as both `analysis` and `result`.
For accounts it saves the meal before reporting completion and returns
`entryId`. Guests store the meal and its `analysisId` together in local storage.
The dashboard and diary count a linked entry once.

Answers and subsequent free-text corrections update that entry. A manual
`PATCH /api/nutrition/entries/:id` closes the analysis and dismisses questions.
Older clients can still submit `POST /api/nutrition/entries` with an owned
`analysisId`. The API applies the edit to the linked entry if one exists.
Deleting an account entry removes the associated private files.

Never accept a client-provided filesystem path, provider metadata or nutrient
snapshot as proof of ownership. The owner is the authenticated subject in the
server-side manifest.

## Retention and operations

- Raw upload bytes exist only in memory.
- The normalized analysis derivative is deleted in `finally`, including timeout,
  refusal, malformed output and provider failure.
- Unattached jobs and guest results expire after 24 hours. Cleanup runs at
  startup and hourly. Guest access requires the original device ID and IP.
- Guests store the thumbnail locally before requesting its removal. A manual
  edit or explicit deletion also removes the temporary analysis. A failed
  thumbnail copy leaves the server copy available for retry until expiry.
- Account entries retain their private thumbnails until the entry is deleted.
- The `nutrition_private` Docker volume is separate from public `/uploads` and
  must be included in backup/restore alongside PostgreSQL.
