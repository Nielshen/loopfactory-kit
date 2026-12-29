/**
 * @loopfactory/mail: EU-native transactional email sending (Scaleway TEM Paris)
 * with secret-file token loading, header-injection protection and an in-memory
 * fake mailer for app tests.
 */
export {
  createFakeMailer,
  type FakeMailer,
  type MailAddress,
  MailError,
  type Mailer,
  type MailMessage,
  type MailResult,
  type NormalizedMessage,
  normalizeAddress,
  validateMessage,
} from "./mail.ts";
export {
  createScalewayTemMailer,
  type MailFetch,
  mailerFromEnv,
  SCALEWAY_EU_REGIONS,
  type ScalewayEuRegion,
  type ScalewayTemConfig,
} from "./scaleway.ts";
