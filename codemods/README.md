# Codemods

A breaking change in a package ships with its codemod in this folder, in
the same pull request. The codemod rewrites a consumer's code to the new
API, so an update pull request in a consumer repository already contains
the changes, and an agent only reviews it.

Each codemod is named after the release that needs it
(`<package>-<version>-<what>.ts`), is idempotent, and has a test with a
before and after fixture.
