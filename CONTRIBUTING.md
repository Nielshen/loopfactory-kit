# Contributing

Thanks for helping. Issues and pull requests are welcome.

## How

1. Fork the repository and create a branch.
2. Make the change and run `bun install && bun run check`.
3. Open a pull request against `main` with a title in
   [Conventional Commits](https://www.conventionalcommits.org/) form, for
   example `feat(sdk): add the ball event type`.

The maintainer reviews and merges. Only the maintainer can merge into
`main`; checks must pass first.

## The kit's design rule

Read the design rule in the [README](README.md#design-rule) before adding
code. In short: packages hold only small, stable contracts and thin
clients; anything opinionated is a template the customer copies. A new
package needs a reason: a contract that must stay compatible across
customers, or something security-relevant. A breaking change ships with
its codemod in `codemods/`.

## Licence of contributions

Source available under FSL-1.1-ALv2 ([LICENSE.md](LICENSE.md)): use, modify and run it,
including commercially for your own business; not for a competing product or
resale; each version becomes Apache-2.0 two years after its release.

Contributions need the [Contributor License Agreement](CLA.md): tick its
box in the pull request template. It lets the maintainer license your
contribution under the kit's licence now and under other licences later,
for example when a version becomes Apache-2.0.

## Conduct and security

See the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues
privately, never in a public issue: see [SECURITY.md](SECURITY.md).
