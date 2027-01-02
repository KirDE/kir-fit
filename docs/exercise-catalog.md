# Exercise catalogue

Fit offers 99 entries across three series. Life Fitness Insignia has 23 models,
Technogym Selection 900 has 28 and BodyCraft XPress has 48 movements. The Prisma
seed and guest mode share the eight starter IDs and 91 optional entries in
`apps/api/prisma/exercise-catalog.json`.

Each BodyCraft movement has its own `xpress-` ID and names in English, German
and Russian. The 42 illustrated exercises in `XpressPoster.pdf` have setup and
movement instructions in all three languages. The four other poster movements
and two additions from `videos.pdf` have no written instructions. Muscle lists
follow the poster where provided.

The catalogue uses 42 exercise photos from the poster, including distinct
forehand and backhand sequences. Three stills from `videos.pdf` cover Standing
Calf Raise, Bowling and Baseball Throw. Baseball Bat Swing, Football Throw and
Hockey Slap Shot keep the fallback icon. The seed and guest mode use the same
image paths and captions.

The workout card, technique view and Settings catalogue link to BODYCRAFT
demonstrations by exercise ID via `apps/web/src/exerciseVideos.json`. The
44 distinct videos for 45 movements come from the supplied QR guide and
[XPress playlist](https://www.youtube.com/playlist?list=PLXZccO748TaqpzfO5U5kN7Rc-beh1eJwa).
Standing Calf Raise (31) and Bowling (42) are separate entries from the QR guide.
Leg Press Calf Raise (32) retains the poster's `xpress-calf-raise` ID and uses
the same optional side attachment as Leg Press (38).
Forehand and backhand share Tennis Swing, and Baseball
Throw uses Overhand Pitch. Baseball Bat Swing, Football Throw and Hockey Slap
Shot have no matching video.

## Existing workouts and new plans

The seed upserts the catalogue by exercise ID. All existing Life Fitness IDs and
image paths stay the same. Technogym IDs start with `tg900-`. No schema change
or history migration is required. Running the seed again leaves existing plan
membership, weekday assignments, active workouts and logged sets intact. Only a
new default plan receives the eight starter exercises.

Both the plan editor in Settings and Edit in the active workout overview use
`ExercisePicker`. The selector above search starts on Life Fitness Insignia.
It also offers Technogym Selection 900, BodyCraft XPress and All machines. The browser remembers
the last choice across both editors in `kirfit_machine_series`. Search matches
the displayed name, English model name or series. A mixed plan may include
the same movement from several brands. Only an exact exercise ID is excluded once
selected. The separate Settings catalogue can also add a model to an active
workout.

Names follow the equipment language preference. Descriptions and technique
instructions follow the interface language. English, German and Russian copy
is available for every Selection 900 model.

## Replacing a machine

In a plan, open the machine settings and choose Replace machine. Saving applies
the change to future starts. Cancelling leaves the plan intact. In an active
workout, choose Edit and replace a machine before its first logged set.
The replacement picker uses the two-way movement matches in
`apps/api/src/analogues.ts` without changing the saved series filter. A
dual-function machine can have more than one alternative. No replacement is
offered when all mapped alternatives are already present.

Replacement preserves the position, set count, minimum and maximum reps, and
rest time. The destination has its own load unit, increment, last weight, reps,
RIR, custom name and notes. In a plan draft the unit and increment come from
the destination's original entry if present, otherwise from its defaults.
Active replacements recover the destination's own settings and last inputs
when available. Completed workouts and progress remain keyed by model ID.

## API and guest behaviour

`POST /api/workouts/:sessionId/exercises` accepts a destination catalogue
`exerciseId`. For a replacement, include `replaceId`, the ID of the current
workout exercise row. The session must be active and owned by the caller.
The destination must be available and unarchived. Ordinary additions are
idempotent and append to the current session.

The server locks the session and the source row before checking for sets.
A missing source, invalid pairing, duplicate destination or started exercise
returns HTTP 409. A successful transaction creates a fresh row ID in the same
position so stale set submissions cannot be attributed to the new machine.
The client waits for pending saves and flushes queued sets before swapping.
Guest mode checks the same pairing, membership and set constraints before
writing the updated session to local storage.

`GET /api/exercises/history` lists machines with logged sets in the user's
completed workouts, including archived machines. The per-model progress query
excludes skipped entries and active workouts. Brand labels distinguish machines
with identical names.

## Manufacturer images and checks

The [image credits](../apps/web/public/exercise-images/CREDITS.md) and
[source manifest](../apps/web/public/exercise-images/SOURCES.json) document
the local WebP files. The original Leg Press and Leg Curl entries use the
Arc Leg Press and Seated Leg Curl images respectively.

- `catalog.test.ts` checks asset hashes, captions, model links, translations
  and the reverse mapping for each Selection 900 machine.
- `guest.test.ts` covers mixed sessions, separate load history, swapping back,
  duplicate and started-machine protection, and unchanged plans and history.
- `workout-plans-ui.test.tsx` and `workout-ui.test.tsx` exercise the two editors.
- `workout-catalog.integration.test.ts` requires an isolated migrated PostgreSQL
  database. It covers ownership, catalogue validation, destination settings,
  history preservation and a concurrent set insertion during replacement.
