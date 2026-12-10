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

## AI assistant (chat panel)
- Netlify function `netlify/functions/chat.mts` (route `/api/chat`) calls Claude (`claude-opus-5-5`) server-side and streams NDJSON back. It can pin comments onto the open script via an `add_comment` tool.
- Set `ANTHROPIC_API_KEY` in Netlify: Site configuration → Environment variables. Get a key at https://platform.claude.com (Settings → API keys).
- "Train" in the chat panel: channel style notes + reference scripts (saved in the browser for now). `retrieveReferences()` in the function is the hook for the Phase 2 reference-video index.
- Local dev: `netlify dev` (plain `vite` has no `/api/chat`).
