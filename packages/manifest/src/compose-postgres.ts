/**
 * Debian, for the certificate is made with the image's own `openssl`: there it
 * comes with the server's package, and the Alpine image has only the library.
 * The Debian release stands in the tag, since another one sorts text otherwise
 * and the indexes of an existing database would no longer fit. The version is
 * the platform's: an older `pg_restore` may not read a newer one's dump.
 */
export const POSTGRES_IMAGE = "postgres:18-trixie";
export const POSTGRES_TLS_SCRIPT = "postgres-tls.sh";
/** Where a dump of the platform goes before the first start. */
export const POSTGRES_DUMP = "initdb/app.dump";
/** The last of its folder, so after whatever else somebody puts there. */
const INIT_SCRIPT = "initdb/zz-app.sh";
/** In `PGDATA`: the first start got to its end. */
const READY_FILE = "app-ready";

const TLS_DIR = "/run/postgres-tls";
const CA_DIR = "/run/postgres-ca";

/** For the URL: the host is the service's name, which the certificate carries. */
export const POSTGRES_AT = "postgres:5432";
/** How an app finds the certificate: the kit's `db.ts` and libpq by the first, other clients in Bun and Node by the second. */
export const POSTGRES_CA_ENV = { PGSSLROOTCERT: `${CA_DIR}/ca.crt`, NODE_EXTRA_CA_CERTS: `${CA_DIR}/ca.crt` };
export const POSTGRES_CA_MOUNT = `postgres_ca:${CA_DIR}:ro`;

/**
 * The certificate signs itself and is no CA: so there is no further key that
 * could sign for other names, and an app that trusts it trusts one host. The
 * settings of `openssl` stand here in full, for each system's own differ.
 */
const SCRIPT = `#!/bin/sh
# Makes the key and the certificate of this bundle's Postgres at the first
# start, and keeps them at every other one. Compose runs it before Postgres:
#   postgres-tls.sh <folder for Postgres> <folder for the app> <Postgres's user>
set -eu
umask 077
tls=$1 ca=$2 owner=$3

work=$(mktemp -d "$tls/.new.XXXXXX")
trap 'rm -rf "$work"' EXIT

if [ ! -s "$tls/server.key" ] || [ ! -s "$tls/server.crt" ]; then
  cat > "$work/openssl.cnf" <<'END'
[req]
distinguished_name = name
x509_extensions = extensions
prompt = no
[name]
CN = postgres
[extensions]
basicConstraints = critical,CA:FALSE
extendedKeyUsage = serverAuth
subjectAltName = DNS:postgres
END
  openssl req -x509 -config "$work/openssl.cnf" -newkey ec -pkeyopt ec_paramgen_curve:P-256 -pkeyopt ec_param_enc:named_curve \\
    -nodes -sha256 -days 3650 -keyout "$work/server.key" -out "$work/server.crt"
  chmod 600 "$work/server.key"
  chmod 644 "$work/server.crt"
  chown "$owner" "$work/server.key"
  # The certificate last: without it the next start makes both again.
  rm -f "$tls/server.crt"
  mv "$work/server.key" "$tls/server.key"
  mv "$work/server.crt" "$tls/server.crt"
fi

# The app's copy, without the key.
cp "$tls/server.crt" "$ca/.ca.crt"
chmod 644 "$ca/.ca.crt"
mv "$ca/.ca.crt" "$ca/ca.crt"
`;

/**
 * On the platform an app's tables are in a schema of its name, which its role
 * finds through a stored `search_path`. A dump holds the schema and not the
 * setting: without it the app would make its tables anew, and come up empty.
 */
const initScript = (appName: string) => `#!/bin/bash
# Postgres's image runs this once, while it makes the database.
set -eo pipefail

dump="\${BASH_SOURCE[0]%/*}/app.dump"
if [ -e "$dump" ]; then
  echo "restoring app.dump"
  pg_restore --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --no-owner --no-privileges --single-transaction "$dump"
else
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'END'
CREATE SCHEMA IF NOT EXISTS "${appName}";
END
fi

# The first line fails if the dump is another app's.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'END'
SELECT '"${appName}"'::regnamespace;
ALTER DATABASE :"DBNAME" SET search_path = "${appName}";
END

# Last: without this file Postgres never counts as healthy, and the app does not start.
touch "$PGDATA/${READY_FILE}"
`;

export const postgresFiles = (appName: string): Record<string, string> => ({ [POSTGRES_TLS_SCRIPT]: SCRIPT, [INIT_SCRIPT]: initScript(appName) });
export const POSTGRES_VOLUMES = { postgres_data: {}, postgres_tls: {}, postgres_ca: {} };

/** Postgres, and the service that makes its certificate and ends. */
export function postgresServices(dbName: string): Record<string, unknown> {
  return {
    "postgres-tls": {
      image: POSTGRES_IMAGE,
      entrypoint: ["sh", `/${POSTGRES_TLS_SCRIPT}`, TLS_DIR, CA_DIR, "postgres"],
      // Root, for a new volume is root's; with no more than it takes to hand Postgres its key and to read the script.
      cap_drop: ["ALL"],
      cap_add: ["CHOWN", "DAC_OVERRIDE"],
      security_opt: ["no-new-privileges:true"],
      network_mode: "none",
      volumes: [`./${POSTGRES_TLS_SCRIPT}:/${POSTGRES_TLS_SCRIPT}:ro`, `postgres_tls:${TLS_DIR}`, `postgres_ca:${CA_DIR}`],
    },
    postgres: {
      image: POSTGRES_IMAGE,
      command: ["postgres", "-c", "ssl=on", "-c", `ssl_cert_file=${TLS_DIR}/server.crt`, "-c", `ssl_key_file=${TLS_DIR}/server.key`],
      restart: "unless-stopped",
      environment: {
        POSTGRES_DB: `\${POSTGRES_DB:-${dbName}}`,
        POSTGRES_USER: "${POSTGRES_USER:-app}",
        POSTGRES_PASSWORD: "${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}",
      },
      volumes: ["postgres_data:/var/lib/postgresql", "./initdb:/docker-entrypoint-initdb.d:ro", `postgres_tls:${TLS_DIR}:ro`],
      depends_on: { "postgres-tls": { condition: "service_completed_successfully" } },
      healthcheck: {
        // Over TCP: while it restores a dump the server listens on its socket alone, and is not ready.
        // The file: after a restore that failed Postgres starts all the same, with what is there.
        test: ["CMD-SHELL", 'test -f "$$PGDATA/' + READY_FILE + '" && pg_isready -h 127.0.0.1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'],
        interval: "5s",
        timeout: "3s",
        retries: 10,
        // For a long restore: until then `up -d` waits instead of giving up. It goes on at once when Postgres is ready.
        start_period: "30m",
      },
      networks: ["internal"],
    },
  };
}
