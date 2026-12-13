# @loopfactory/constructs

Typed descriptions of an app's capabilities (database, events, mail and
others) as the Kubernetes resources the Loopfactory platform understands,
for cdk8s.

**Why it is a package:** the capability resources are a contract with the
platform; typing them in one versioned place keeps every customer's
manifests valid across platform releases. Plain YAML works as well.

Pre-release: a placeholder that builds and tests; the constructs are not
written yet. Optional, like every package in this kit.
