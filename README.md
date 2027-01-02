# Loopfactory kit

Building blocks for apps on the Loopfactory platform, an agents-first
developer platform: a few small, versioned packages for the contracts that
must stay stable across customers, plus templates and examples that agents
copy and adapt. Status: **pre-release**, nothing is stable yet.

## Design rule

The kit must never box in the agents that build with it, nor limit what each
customer can do.

- **Packages hold only small, stable primitives:** types and contracts (the
  extension contract, ball events, capabilities), thin clients and the
  design tokens. No frameworks, no hidden magic, no opinionated flows, few
  dependencies.
- **Anything opinionated ships as a template or example** (pages, flows,
  starters, the standard console modules). The agent copies and adapts it,
  and the customer owns the copy.
- **Every package is optional and replaceable.** Nothing requires another,
  and a customer can use none.
- **A new package needs a reason:** a contract that must stay compatible
  across customers, or something security-relevant.

## Layout

| Path | What |
|---|---|
| `packages/sdk` | contracts and thin clients (placeholder) |
| `packages/constructs` | typed capability resources for cdk8s (placeholder) |
| `packages/tokens` | design tokens (Loop-Blue) as CSS, JSON and TS |
| `packages/auth` | sign-in at any OpenID Connect issuer: the code flow with PKCE and a client key, sessions in the app's Postgres, an exact origin check, sign-out |
| `packages/files` | customer files on any S3-compatible store: presigned uploads and downloads, tenant-scoped keys, quotas, metadata in Postgres |
| `packages/mail` | transactional mail from an app's server through Scaleway in Paris: checked addresses and headers, a key file read anew for each message, a fake for tests |
| `packages/manifest` | schema, parser and `lf-manifest check` for an app's `app.toml`: what it asks the platform for, denied by default; `lf-manifest standalone` renders it for any Kubernetes ([Leaving: run your app anywhere](docs/leaving.md)) |
| `packages/lf` | the command `lf`: writes an app's first `app.toml` and names every fault before a push ([the rules](docs/app-rules.md)) |
| `packages/migrate` | an app's database migrations: SQL files with checksums, `lf-migrate check`, and one transaction for all that is missing, with the caller's database client |
| `packages/console-protocol` | the console's capability protocol v1: wire types, subjects, error codes, the op list, the permission table, guards and the scenario catalogue |
| `templates/` | templates and examples to copy |
| `curated/` | the [curated list](curated/README.md): the only crates and npm packages a tenant app may depend on |
| `codemods/` | one codemod per breaking change |
| `site/` | the landing page: static `index.html`, a favicon and a copy of the tokens' CSS, no build step |

**Writing an app?** [Fast apps](docs/fast-apps.md): ten short rules with measured
figures, for people and coding agents.
**Making the portal yours?** [Your portal, your look](docs/portal-design.md): name,
logo, colours and pages of your own.

## Develop

```sh
bun install
bun run check                            # typecheck, lint, tests, template build
bun run --cwd templates/portal/web dev   # the console template on mock data
(cd templates/portal && cargo test)      # the console's server, see its README
(cd templates/wasm-app && cargo test)    # the component template, see its README
```

## Licence

Source available under FSL-1.1-ALv2 ([LICENSE.md](LICENSE.md)): use, modify and run it,
including commercially for your own business; not for a competing product or
resale; each version becomes Apache-2.0 two years after its release.

Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md).
