# STATUS: Label Maker (label-maker-emby)

Last updated: 2026-12-16 (later). Master state document: `docs/HANDOFF.md` section 0 (rewritten after every release). Decisions with reasons: `DECISIONS.md` here (search it) and the dated log in HANDOFF sections 11 to 37.

## What this is
An Emby plugin that watches music inbox folders, matches albums on MusicBrainz, tags files like Picard, renames them with Picard's stock script, files them into the library with undo, and fetches missing cover art. Dry run is on by default. GitHub `feerlessleadr/label-maker-emby` (public, MIT).

## Current state
- Latest release `v0.1.13.0` (2026-12-16, tag on `e09aadc`, 926720 bytes, SHA-256 `03bea569793d3b6068fd0171f0c5a4d40d6a429805f91b35a033e46b6b0e796b`): destination folders per album. Before it `v0.1.12.0` (tag on `7eb8499`, 884736 bytes, SHA-256 `3f3261b7404f66e6ae6d42fab6a7693926004352e1573a96460515b6ed3819b3`): the restyle in the Seasonal Pass style. Earlier: 0.1.11.0 status websocket channel.
- `main` equals `origin/main` at the 0.1.13.0 notes commit (plus the docs commit that follows it).
- 381 unit tests and 83 live checks pass (the live test starts its own private Emby on port 8196). Page files are unchanged since 0.1.9.0.
- Calibration on 287 real albums: 82% of full albums filed automatically (98% on the right album), 86% of single tracks (99%). Song-title search on 40 albums with the name removed: all 40 reach review, the right album first for 30 (the 10 misses are single songs on many albums).
- The owner installed it on the production server. On 2026-10-19 they reported dry run found the right match for 1 single and 1 album, and found one bug (fixed in 0.1.6.0). Full trial results are not in.

## Done this session (2026-10-19 to 2026-11-03)
Released 0.1.6.0 to 0.1.11.0 (see Current state), each on the owner's "publish it", each with the published DLL checked (SHA-256, live test). Fixed two serious bugs on the way: Ready albums not filed after dry run was turned off, and tracks arriving later in an already filed folder never being filed. Rewrote HANDOFF section 0 as a full snapshot, backfilled `DECISIONS.md`, added the workspace entries, committed and pushed (`ede13db`).

## In progress
Nothing. Both releases are published and the published DLLs passed the live test (0.1.12.0: 70 checks; 0.1.13.0: 83 checks, plus a hands-on click-through of the 0.1.13.0 page on a private instance: all tabs shown, Destinations card, no errors of ours in the console). The 0.1.12.0 page was clicked through on the identical source before release, not again on its downloaded DLL (0.1.13.0 supersedes it).

## Very next action
Tell the Embidextrous session about the destination routes (docs/API.md, docs/NOTIFICATIONS.md section 6, WORKSPACE connection 7). Owner: install 0.1.13.0 and check the "who can see" line against the real Music folders (Kids Music, Music, ParentsMusic, SharedMusic); this is the unverified part (HANDOFF 39).

## Next steps
1. Fix whatever the owner's production trial shows. Reproduce on a private instance first (`-KeepRunning`), by the owner's path (dashboard sidebar > Advanced > Label Maker).
2. The owner tells the Embidextrous session that `docs/NOTIFICATIONS.md` sections 12 and 13 exist. The app's Library tab (and its use of the status channel) is not built yet.
3. Release 1.0 after a successful trial and the owner saying "publish it".
4. Ideas nobody asked for yet (offer, do not start): better suggestions for a single song on many albums; a setting for the classical/audiobook safety net; embedding the cover in the tags; a release-group fallback for covers; comparing quality, not only file size, when offering "replace".

## Open questions
- None blocking. Whether genre-based recognition of classical music and audiobooks is too eager is unknown until the owner re-exports their library (`tools/Export-LibraryTags.ps1` now writes genre) and someone runs `tools/LabelMaker.Calibrate --media-only`.

## Known issues and traps
See HANDOFF section 0 "Traps learned the hard way". The biggest: a Windows UAC prompt may block the live test unless the owner approves it at the machine within about three minutes (trap 13); the browser pane caches old page scripts (trap 15); MusicBrainz sometimes answers "busy" (trap 8). Never use `perl -0pi` with `|` in patterns (it broke 0.1.1.0).

## Not verified in the field
- Everything from 0.1.6.0 on against the real server and library: cover download from the real Cover Art Archive, keep both and replace and file-only-new, later tracks in a filed folder, song-title suggestions, classical, audiobook and podcast hold, genre-based recognition.
- The Android app using either websocket channel.

## Connections (details in WORKSPACE.md)
- Embidextrous subscribes with `LabelMakerEventsStart` (`"0,30000,<afterSeq>,<token>"`) and `LabelMakerStatusStart` (`"0,30000,<token>"`). This repo owns the plugin side (`docs/NOTIFICATIONS.md`, `docs/API.md`). The shared event shape is in `C:\dev\embidextrous\docs\push-contract.md`. Never edit the app from here.
- MusicGrabber (three instances) writes the inbox folders. MusicBrainz and the Cover Art Archive are the only outside services.
- Hall Pass (`C:\dev\hall-pass-emby`) is the template repo. It tags files after Label Maker files them into the library.

## Owner to-dos (manual)
Update to the latest release and keep dry run on. Work one lane at a time. Report what the Ready and review lists show, and anything odd with covers, duplicates, later tracks, or classical and spoken-word folders. Tell the Embidextrous session about the status channel. Approve the Windows admin prompt when a session runs the live test. Optional: re-run the library export for genres.
