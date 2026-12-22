# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `tsrs` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.

## Reference library (References panel)
- Searchable, tagged library of playable reference clips. Table `reference_clips` (title, category, tags[], notes, source youtube|drive|upload|url, url, drive_id, start_sec/end_sec). Uploads go to the public storage bucket `references` (≤50 MB on the free plan).
- Search matches title, category, notes and `#tags`; tag chips filter (AND). `/` focuses search, Esc clears.
- Drive / upload / URL refs can be dragged onto the timeline (added to the clip bin under "References"). YouTube refs play in the panel only.
- The old AI chat panel was removed (see git history, PR #1).

## Backups (no data loss)
- **Version history:** a database trigger saves every insert/update/delete of scripts, comments, timelines, references and team members into `history` (autosaves within 2 min are merged). The app can read it but never edit or delete it.
- **Daily zip:** edge function `supabase/functions/backup` zips all tables, history and uploaded files into the private `backups` bucket at 02:00 IST (pg_cron). Daily for 90 days, then one per month forever.
- **Restore:** Backups page (`#/backups`, or **History** in a project): restore any script/timeline version, undelete items, download a zip, or restore a whole zip.
- Setup: run `supabase/migrations/20261211_*.sql`, deploy the `backup` function.

## Motion graphics + sound design planning
- Two planning tracks under Refs: **MG** (type, on-screen text, AE preset name, asset link, notes) and **Sound** (SFX / Music / Ambience / Riser-Hit / Silence-Drop, description, asset or library file, notes). Stored as optional `mg` / `sfx` arrays in the timeline JSON, so older timelines load unchanged.
- `+ MG` / `+ Sound` add an item at the playhead and open the side editor; double-click an item (or select it and press Edit) to edit. Items can overlap (stacked in sub-rows); select, move, trim, snap, razor, copy/paste, delete and undo work as on the other tracks. Drop script text on the MG lane for a quote card.
- Export: MG and sound items become Premiere sequence markers named `MG: <type> — <preset or text>` / `SFX: <kind> — <description>` (comment = notes + asset link). Optional "Placeholders" adds MG slots as disabled colour mattes on V2+. "MG + sound cue sheet (.csv)" exports timecodes for the team.
- `npm run test:export` checks the XML (needs `xmllint`) and marker frames at 25 and 29.97 fps.
