# `@loopfactory/mail`

EU-native transactional email sending for Loopfactory apps — zero US
sub-processors, zero external dependencies.

- **Scaleway Transactional Email (`fr-par`, Paris):** sends password resets,
  magic links and transactional notifications via HTTPS inside the EU.
- **Secret-file rotation:** reads `APP_SECRETS_DIR/mail-api-key` (or
  `MAIL_SECRET_FILE`) on each send so OpenBao key rotations take effect without
  restarting the app.
- **Strict input validation:** blocks CR/LF/NUL header injection, caps
  recipients and body size, and never echoes tokens in errors.
- **Offline test fake:** `createFakeMailer()` records sent messages in memory
  so app tests run without network access.

## Usage

In `app.toml`:

```toml
[network]
outbound = ["api.scaleway.com"]

[secrets]
mail-api-key = "Scaleway Transactional Email API secret key"
```

In your server:

```ts
import { mailerFromEnv } from "@loopfactory/mail";

const mailer = mailerFromEnv(process.env);
await mailer.send({
  to: "alice@example.de",
  subject: "Passwort zurücksetzen",
  text: "Dein Reset-Link: https://app.example.eu/reset/...",
});
```
