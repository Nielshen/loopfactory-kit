/**
 * The journeys' `test`, with the guard (guard.ts): every journey fails on
 * an axe finding, a CSP report, a console error or a request to another
 * origin. The app's own fixtures go here.
 */
export { expect, type Finding, type FindingKind, Guard, test } from './guard.ts';
