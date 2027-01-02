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

## Narration (ElevenLabs)
- Timeline → **Narration**: pick a voice and narrate the script. Its lines go onto the Script track (headings and footage blocks are not read aloud), taking turns with the clips in script order. What people say in a clip, written out under it (`Detective: “…”`), is skipped. It plays with the timeline, and footage sound drops under it. **M** on the Script track mutes it.
- Edge function `supabase/functions/narrate` holds the ElevenLabs key and caches audio in the private `narration` bucket, so the same line, voice and model is only paid for once.
- Setup: run `supabase/migrations/20261227_narration.sql`, deploy `narrate` with JWT verification off (it checks a passcode itself), and add the secrets `ELEVENLABS_API_KEY` and `NARRATION_PASSCODE` (12+ characters) under Edge Functions → Secrets.

## Build timeline from script
- Timeline → **Build from script** finds the links in the script with their times (`Clip @ 23.31 — 23.40` is minutes.seconds), shows a list to check, then puts footage blocks in the script and clips on the timeline in script order. It also puts the narration lines on the Script track, taking turns with the clips: a line never plays under a video clip, while still images stay on screen (`src/timeline/turns.ts`). Later edits keep this. Undo with ↶ above the script. Code: `src/lib/links.ts`, `src/BuildFromScript.tsx`.
- Still images are clips whose `mime` starts with `image/`. They last 5 s by default and stretch freely.
- Edge function `supabase/functions/grab-image` copies linked pictures into the public `references` bucket (`script-images/`). It only opens links that are in the saved script. Deploy it with JWT verification off.

## Claude connector
- Edge function `supabase/functions/mcp` is a remote MCP server. Add it in Claude as a custom connector: `https://iemshfpfncitotmujnus.supabase.co/functions/v1/mcp`, sign-in method **API key**, sent as `Authorization: Bearer`.
- Tools: list, read, create, edit and rewrite scripts; add, reply to and resolve comments. No delete tool. Every change saves the old version to `history` first.
- Keys: only hashes are stored, in `connector_keys` (see `supabase/migrations/20261225_connector_keys.sql` to add or turn off a key). Deploy the function with JWT verification off, because it checks the key itself.
- The editor checks for outside changes every 4 seconds. It loads them if you have no unsaved typing, and otherwise asks which version to keep.

## Hosting (Cloudflare Workers)
- Static site: `wrangler.jsonc` serves `dist`. The GitHub repo is connected in Cloudflare (Workers & Pages → `draft-maker`), so every merge to `main` goes live. Run any database migration a change needs before merging it.
- Build command `npm run build`, deploy command `npx wrangler deploy`. Supabase values are in `.env.production`; `VITE_GOOGLE_API_KEY` is a build variable in Cloudflare (Settings → Build).
