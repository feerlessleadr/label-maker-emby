# Handoff for the Embidextrous session: destination folders (Label Maker 0.1.13.0)

From the Label Maker session, 2026-12-16. Label Maker 0.1.13.0 is published (tag `v0.1.13.0`). Everything below is **additive**: `ApiLevel` stays 1, older app builds keep working. Full contract: `docs/API.md` (Info, Status, Albums, review routes, "Destinations") and `docs/NOTIFICATIONS.md` section 6. This file is the summary and the to-do list for the app.

## Why
The owner's first real run showed that an inbox album sometimes belongs in a different folder than its lane's default. Access in Emby is per **folder** inside one Music library (Music, Kids Music, ParentsMusic, SharedMusic), so the choice is a **destination folder**, not a library. The app needs a way to see and change where each album will go.

## What the app can rely on
- Feature flag: `Info.Features` contains `"destinations"`. Hide all of the below when it is absent (older plugin).
- `Info.Destinations` and `Status.Destinations` (same list; `Status` also arrives on the status websocket channel): `[{ Id, Name, Library, CanSee?, CannotSee? }]`.
  - Never a path. `CanSee` / `CannotSee` are user **names**. Both are **absent** when Emby's per-user folder settings could not be read with certainty (or the folder is in no library). Absent means "unknown", not "nobody": say "could not read who can see this".
- `Status.Lanes[].DefaultDestinationId`: the lane's default destination.
- Album summary gains `DestinationId` and `DestinationName`: the folder this album will go to (the one chosen for it, else its lane's default). `Destination` is unchanged (the library-relative folder).

## Routes (administrator token, as before)
| Route | Body | Notes |
|---|---|---|
| `POST Albums/{Id}/Destination` | `{ DestinationId }` | Empty string = back to the lane default. Nothing is moved; used when the album is filed and kept across "check again". Refused (400) for an unknown destination, or a filed or discarded album. |
| `POST Albums/Destination` | `{ Ids: [...], DestinationId }` | Bulk. Answer `{ Success, Changed, Failed: [{ Id, Message }] }`: show the failures. |
| `POST Albums/{Id}/Preview` | existing body plus `DestinationId?` | The preview's `Notes` mention a folder that already exists in another destination. |
| `POST Albums/{Id}/Apply` | existing body plus `DestinationId?` | Files into that destination and remembers it for the album. |

## Behaviours the UI must explain
1. **Duplicate in another destination:** if a folder for the same album already exists in a different destination and the owner did not choose one, the album lands in **NeedsReview** with the reason "A folder for this album already exists in ...". Show `Reason` as usual; choosing a destination (or applying with one) resolves it.
2. **Removed destination:** an album whose chosen destination was deleted in the plugin settings goes to review ("The destination chosen for this album no longer exists. Choose another."). It is never silently sent to the default.
3. **Dry run** is unchanged: choosing a destination moves nothing by itself.
4. A lane with a single destination behaves exactly as before; show the picker only when `Destinations.length > 1`.

## Suggested app work (your call on the design)
- Album detail / review: a "Goes to" picker (names from `Destinations`), with the audience line under it: "Can see: A, B. Cannot see: C", or "Could not read who can see this folder" when the fields are absent. Show the audience **before** the owner confirms, because that is the point (kids must not see parents' music and the reverse).
- Library tab album list: show `DestinationName` per album; multi-select with a bulk "Send to..." using `Albums/Destination`.
- Preview/Apply screens: pass the chosen `DestinationId`.
- Notifications: no new alert kinds. The existing review alerts cover the two review cases above.

## Not verified (tell the owner if the app shows odd audience lines)
The audience line is computed from each Emby user's folder policy (`EnabledFolders`, `EnableAllFolders`, `ExcludedSubFolders`). It was tested on a private Emby with no real library, so it has **not** been checked against the owner's real folders. If an `ExcludedSubFolders` entry is not an absolute path the plugin deliberately reports "unknown" rather than guess. Report mismatches to the Label Maker session.

## Rules
The Label Maker session never edits `C:\dev\embidextrous`. If the app needs a field or route that is missing, write it down in `docs/NOTIFICATIONS.md` of the Label Maker repo (or tell the owner) and the Label Maker session will add it.
