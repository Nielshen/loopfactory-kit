# Codemods

A breaking change in a package ships with its codemod in this folder, in
the same pull request. The codemod rewrites a consumer's code to the new
API, so an update pull request in a consumer repository already contains
the changes, and an agent only reviews it.

Each codemod is named after the release that needs it
(`<package>-<version>-<what>.ts`), is idempotent, and has a test with a
before and after fixture.

## Template codemods

A template change that moves a file ships a template codemod here, in the
same pull request, so `lf-kit update` carries a copy's changes to the new
path. A template codemod is data, never code: `lf-kit` runs nothing from
the kit.

`<template>-<version>-<what>.json`, the version starting with a digit,
for example
`portal-0.3.0-api-client.json`:

```json
{
  "template": "portal",
  "version": "0.3.0",
  "description": "web/src/api/fetch.ts is web/src/api/client.ts now.",
  "renames": [{ "from": "web/src/api/fetch.ts", "to": "web/src/api/client.ts" }],
  "replacements": [{ "in": ["web/src/"], "from": "@/api/fetch", "to": "@/api/client" }]
}
```

- `renames` moves a template file. The template at the copy's locked
  version must have `from` and not `to`, and the new version `to` and not
  `from`. The copy's version of `from` is merged three ways into `to`.
- `replacements` replaces a literal text in the copy's own files below the
  listed directories before the merge, such as an import of the moved
  file in a screen the customer added.
- `lf-kit update` applies the codemods the new version's kit has and the
  locked version's kit does not have, in version order. A codemod stays
  in the folder after its release, so an older copy still gets it. An
  update that spans several releases applies all of their codemods, in
  version order, and each rename must still hold between the two versions
  the update spans: a file moved twice (`a` to `b`, then `b` to `c`), or
  moved and then removed, needs one update per release.
- Paths are relative to the template and stay inside the copy; no `..`, no
  absolute path.
- The unit tests of `packages/kit-update` hold a codemod of this kind
  (`fixtures/new/codemods/`); the upgrade rehearsal
  (`scripts/upgrade-rehearsal/`) runs every template change against a
  customised copy.
