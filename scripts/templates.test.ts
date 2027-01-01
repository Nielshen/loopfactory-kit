import { expect, test } from 'bun:test';
import { HtmlValidate } from 'html-validate';
import { parseCodemod } from '../packages/kit-update/src/source.ts';
import { HASHED_NAME, WORD_NAME } from '../packages/manifest/src/caddyfile.ts';
import { parseAppManifest, renderStandalone } from '../packages/manifest/src/index.ts';
import { outboundHosts } from '../templates/bun-app/src/kit/http.ts';
import { checkMigrations } from '../templates/bun-app/src/kit/migrations/index.ts';
import { hasHash } from '../templates/bun-app/src/kit/web.ts';
import { staticDir } from '../templates/static-site/scripts/build.ts';

const allTemplates = ['wasm-app', 'portal', 'bun-app', 'landing-page', 'static-site'] as const;
type Template = (typeof allTemplates)[number];

const read = (template: Template, path: string) =>
  Bun.file(new URL(`../templates/${template}/${path}`, import.meta.url)).text();

async function manifest(template: Template) {
  const result = parseAppManifest(await read(template, 'app.toml'));
  if ('errors' in result) throw new Error(result.errors.map((e) => `${e.path}: ${e.message}`).join('\n'));
  return result;
}

for (const template of allTemplates) {
  test(`the ${template} template has a valid app.toml`, async () => {
    expect((await manifest(template)).warnings).toEqual([]);
  });
}

test('the wasm-app build names the component its Cargo.toml builds', async () => {
  const name = /^name = "([^"]+)"$/m.exec(await read('wasm-app', 'Cargo.toml'))?.[1] ?? '(missing)';
  const wash = await read('wasm-app', '.wash/config.yaml');
  expect(wash).toContain(`component_path: target/wasm32-wasip2/release/${name.replaceAll('-', '_')}.wasm`);
});

test('the Rust templates share one toolchain, the one CI pins', async () => {
  // CI pins the sha256 of one channel manifest for every template. The
  // portal is a native server and needs no WebAssembly target.
  const wasm = await read('wasm-app', 'rust-toolchain.toml');
  expect(await read('portal', 'rust-toolchain.toml')).toBe(wasm.replace('targets = ["wasm32-wasip2"]\n', ''));
});

test('the Rust templates share the gate configs and the lint set', async () => {
  // The kit files below carry #[expect]s: a template without the same lints
  // would fail them as unfulfilled expectations.
  for (const file of ['rustfmt.toml', '.config/nextest.toml']) {
    expect(await read('portal', file)).toBe(await read('wasm-app', file));
  }
  // The portal is a native server, in which tokio's sockets would work: its
  // clippy.toml is the other's and refuses those too.
  const clippy = (await read('portal', 'clippy.toml')).split('\n');
  const own = clippy.filter((line) => line.includes('"tokio::net::') || line.includes("The portal's own"));
  expect(own).toHaveLength(10);
  expect(clippy.filter((line) => !own.includes(line)).join('\n')).toBe(await read('wasm-app', 'clippy.toml'));
  const lints = (toml: string) => toml.slice(toml.indexOf('[workspace.lints.rust]'), toml.indexOf('\n[lints]'));
  const portal = lints(await read('portal', 'Cargo.toml'));
  expect(portal).toContain('allow_attributes_without_reason = "deny"');
  expect(lints(await read('wasm-app', 'Cargo.toml'))).toBe(portal);
});

test('the kit traits and fakes are the same in both Rust templates', async () => {
  // A copy until the kit ships them as one crate; change both together.
  for (const file of ['src/kit/mod.rs', 'src/kit/stream.rs', 'src/kit/fake.rs']) {
    expect(await read('portal', file)).toBe(await read('wasm-app', file));
  }
});

test('the browser journeys share their guard and harness in both Rust templates', async () => {
  // Copied, not shared: each template is copied into a product repo alone.
  for (const file of ['e2e/guard.ts', 'e2e/harness.ts']) {
    expect(await read('portal', file)).toBe(await read('wasm-app', file));
  }
});

test('the wasm-app code uses only what its app.toml names', async () => {
  const { manifest: app } = await manifest('wasm-app');
  const source = await read('wasm-app', 'src/app.rs');
  const constant = (name: string) => source.match(new RegExp(`pub const ${name}: &str = "([^"]+)";`))?.[1];

  const kv = app.capabilities?.keyvalue;
  const buckets = typeof kv === 'object' ? kv.buckets : [];
  expect(buckets).toContain(constant('NOTES_BUCKET') ?? '(missing)');
  expect((app.call ?? []).map((c) => c.subject)).toContain(constant('GREETER_SUBJECT') ?? '(missing)');
});

test('the wasm-app dev grants match app.toml', async () => {
  const wash = await read('wasm-app', '.wash/config.yaml');
  expect(wash).toContain('subject-allow: greeter.greet');
  expect(wash).toContain('bucket-allow: notes');
});

test('the portal asks for the platform capabilities and the chat store, and is a service', async () => {
  const { manifest: app } = await manifest('portal');
  expect(app.kind).toBe('service');
  expect(app.capabilities).toEqual({
    platform: ['identity', 'delivery', 'insight'],
    keyvalue: { buckets: ['chat-state'] },
    messaging: { streams: ['chat'] },
  });
  expect(app.call ?? []).toEqual([]);
});

test('the portal code uses the bucket and the stream its app.toml names', async () => {
  const { manifest: app } = await manifest('portal');
  const source = await read('portal', 'src/chat/mod.rs');
  const constant = (name: string) => source.match(new RegExp(`pub const ${name}: &str = "([^"]+)";`))?.[1];
  const kv = app.capabilities?.keyvalue;
  const messaging = app.capabilities?.messaging;
  expect(typeof kv === 'object' ? kv.buckets : []).toEqual([constant('BUCKET') ?? '(missing)']);
  expect(typeof messaging === 'object' ? messaging.streams : []).toEqual([constant('STREAM') ?? '(missing)']);
});

test('the portal image is a static binary alone, not root, on pinned bases', async () => {
  const file = await read('portal', 'Containerfile');
  const channel = /^channel = "([^"]+)"$/m.exec(await read('portal', 'rust-toolchain.toml'))?.[1] ?? '(missing)';
  // Never a nightly: deny.toml ignores RUSTSEC-2026-0620 for that reason.
  expect(channel).toMatch(/^\d+\.\d+\.\d+$/);
  const bases = [...file.matchAll(/^FROM (\S+)(?: AS \S+)?$/gm)].map((m) => m[1] ?? '');
  expect(bases).toHaveLength(3);
  expect(bases[0]).toMatch(/^oven\/bun:\d+\.\d+\.\d+-slim@sha256:[0-9a-f]{64}$/);
  expect(bases[1]).toMatch(new RegExp(`^rust:${RegExp.escape(channel)}-alpine@sha256:[0-9a-f]{64}$`));
  expect(file).toContain(`RUSTUP_TOOLCHAIN=${channel} `);
  expect(bases[2]).toBe('scratch');
  // The crates stand in the binary, for a scanner; the tool is pinned.
  expect(file).toMatch(/^RUN cargo install cargo-auditable --version \d+\.\d+\.\d+ --locked$/m);
  expect(file).toContain('cargo auditable build --release --locked ');
  // The UI is built with the Bun the kit pins, as the bun-app template's pages are.
  expect(await read('bun-app', 'Containerfile')).toContain(`FROM ${bases[0]} AS pages\n`);
  // What ships: one file, one user, the console's port and the probes'.
  expect(file.slice(file.indexOf('FROM scratch')).trim().split('\n')).toEqual([
    'FROM scratch',
    'COPY --from=server /out/server /server',
    'USER 1000:1000',
    "# The console, and the health check for the platform's probes.",
    'EXPOSE 8080 8081',
    'ENTRYPOINT ["/server"]',
  ]);
  const ignored = await read('portal', 'Containerfile.dockerignore');
  for (const entry of ['.git', '**/node_modules', '**/target', '**/.env*']) expect(ignored.split('\n')).toContain(entry);
});

test('the portal has the dev commands: dev, dev:ui and verify', async () => {
  const pkg = JSON.parse(await read('portal', 'package.json')) as { scripts?: Record<string, string> };
  expect(pkg.scripts).toEqual({
    dev: 'bun scripts/dev.ts',
    'dev:ui': 'bun run --cwd web dev:ui',
    verify: 'bun scripts/verify.ts',
  });
});

/** Every file below `dir` of the portal whose name matches `name`. */
async function portalFiles(dir: string, name: RegExp): Promise<string[]> {
  const glob = new Bun.Glob('**/*');
  const out: string[] = [];
  const base = new URL(`../templates/portal/${dir}/`, import.meta.url).pathname;
  for await (const path of glob.scan({ cwd: base })) if (name.test(path)) out.push(`${dir}/${path}`);
  return out.sort();
}

test('no product code of the portal names the fake capabilities, a fault or a scenario', async () => {
  // The fake lives in @loopfactory/console-protocol/fake and only the dev
  // scripts and the smoke test use it; `?fault=` and `?scenario=` exist
  // only there. The product is the server's Rust and the web's src/
  // outside src/dev/ (the demo build's fixture responder) and the tests.
  // test/no-fake.ts checks the built server and web/dist the same way.
  const rust = [...(await portalFiles('src', /\.rs$/)), ...(await portalFiles('crates', /^[^/]+\/src\/.*\.rs$/))];
  const web = (await portalFiles('web/src', /\.(ts|tsx)$/)).filter((p) => !p.startsWith('web/src/dev/') && !/\.test\.tsx?$/.test(p));
  expect(rust.length).toBeGreaterThan(10);
  expect(web.length).toBeGreaterThan(10);
  const offenders: string[] = [];
  for (const path of [...rust, ...web]) {
    const code = (await read('portal', path))
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');
    if (/console-protocol\/fake|lf-fake-capabilities/.test(code)) offenders.push(`${path}: imports the fake`);
    if (/["'`](fault|scenario)["'`=]/.test(code)) offenders.push(`${path}: reads fault or scenario`);
  }
  expect(offenders).toEqual([]);
});

test("the protocol package's browser entry does not reach the fake", async () => {
  const entry = await Bun.file(new URL('../packages/console-protocol/src/index.ts', import.meta.url)).text();
  expect(entry).not.toContain('fake');
  for (const file of ['guards.ts', 'ops.ts', 'subjects.ts', 'types.ts']) {
    expect(await Bun.file(new URL(`../packages/console-protocol/src/${file}`, import.meta.url)).text()).not.toContain('./fake/');
  }
});

test('the bun-app template is a Bun service with Postgres as its one package and a hardened Containerfile', async () => {
  const { manifest: app } = await manifest('bun-app');
  expect(app.kind).toBe('service');
  // The platform refuses a release that asks for scaling, so a copy could not be released.
  expect(app.scaling).toBeUndefined();
  expect(app.capabilities).toEqual({ postgres: true });

  const pkg = JSON.parse(await read('bun-app', 'package.json')) as {
    dependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };
  expect(pkg.dependencies ?? {}).toEqual({ postgres: '4.3.0' });
  expect(pkg.scripts?.['start']).toBe('bun src/server.ts');
  expect(pkg.scripts?.['test']).toBe('bun test');
  expect(pkg.scripts?.['check']).toBe('bun run migrate check && bun run typecheck && bun test');

  const containerfile = await read('bun-app', 'Containerfile');
  // Built where there is a shell, shipped without one, both with the same Bun.
  const [packages, pages, shipped] = [...containerfile.matchAll(/^FROM (\S+)/gm)].map((match) => match[1] ?? '');
  expect(packages).toMatch(/^oven\/bun:\d+\.\d+\.\d+-slim@sha256:[0-9a-f]{64}$/);
  expect(pages).toBe(packages ?? '(missing)');
  expect(shipped).toMatch(/^oven\/bun:\d+\.\d+\.\d+-distroless@sha256:[0-9a-f]{64}$/);
  expect(shipped?.split('-')[0]).toBe(packages?.split('-')[0]);
  expect(containerfile).toEndWith('ENTRYPOINT ["/usr/local/bin/bun"]\nCMD ["src/server.ts"]\n');
  expect(containerfile).not.toContain(':latest');
  const copies = containerfile.split('\n').filter((line) => line.startsWith('COPY '));
  expect(copies).toEqual([
    'COPY package.json bun.lock ./',
    'COPY package.json ./',
    'COPY src ./src',
    'COPY --chown=0:0 --chmod=0444 package.json app.toml ./',
    'COPY --from=packages --chown=0:0 /app/node_modules ./node_modules',
    'COPY --chown=0:0 migrations ./migrations',
    'COPY --chown=0:0 src ./src',
    'COPY --from=pages --chown=0:0 /app/dist ./dist',
  ]);
  expect(containerfile).not.toContain('server.test.ts');
  expect(containerfile).toContain('USER 1000:1000');
  expect(containerfile).toContain('TMPDIR=/tmp');

  // The image installs from the template's own lock file, which the workspace does not keep up to date.
  const lock = Bun.JSONC.parse(await read('bun-app', 'bun.lock')) as { workspaces: Record<string, unknown>; packages: Record<string, unknown[]> };
  const { dependencies, devDependencies } = JSON.parse(await read('bun-app', 'package.json'));
  expect(lock.workspaces).toEqual({ '': { name: 'bun-app', dependencies, devDependencies } });
  expect(lock.packages['postgres']?.[0]).toBe('postgres@4.3.0');

  // What `COPY src` must not bring along; app.toml must come, for the allowed hosts.
  const dockerignore = (await read('bun-app', '.dockerignore')).split('\n');
  const tests = ['**/*.test.ts', 'src/test-app.ts', 'src/kit/testing.ts', 'src/kit/dev.ts'];
  for (const entry of ['.git', '.env*', 'node_modules', ...tests]) expect(dockerignore).toContain(entry);
  expect(dockerignore).not.toContain('app.toml');
  const gitignore = (await read('bun-app', '.gitignore')).split('\n');
  for (const entry of ['node_modules', '.env*']) expect(gitignore).toContain(entry);

  // An app without a database keeps the endpoints and leaves the client out.
  const endpoint = new URL('../templates/bun-app/src/kit/endpoint.ts', import.meta.url).pathname;
  const endpoints = await Bun.build({ entrypoints: [endpoint], target: 'bun', metafile: true });
  const reached = Object.keys(endpoints.metafile?.inputs ?? {});
  expect(reached.some((path) => path.endsWith('/db-errors.ts'))).toBe(true);
  expect(reached.filter((path) => /node_modules|\/db\.ts$/.test(path))).toEqual([]);

  // Everything the server reaches is in the image: Bun, the one package and the app.
  const root = new URL('../templates/bun-app/', import.meta.url).pathname;
  const built = await Bun.build({ entrypoints: [`${root}src/server.ts`], target: 'bun', metafile: true });
  const inputs = Object.entries(built.metafile?.inputs ?? {});
  expect(inputs.length).toBeGreaterThan(5);
  for (const [path] of inputs) {
    if (path.includes('node_modules')) expect(path).toContain('/postgres@4.3.0/');
    expect(path).not.toMatch(/testing\.ts$|test-app\.ts$|dev\.ts$/);
  }
});

test("bun-app's page is valid HTML, and nothing of the server reaches the browser", async () => {
  const root = new URL('../templates/bun-app/', import.meta.url).pathname;
  const validator = new HtmlValidate({ extends: ['html-validate:recommended', 'html-validate:document'], rules: { 'doctype-style': 'off', 'void-style': 'off', 'require-sri': ['error', { target: 'crossorigin' }] } });
  const report = await validator.validateString(await read('bun-app', 'src/web/index.html'), 'templates/bun-app/src/web/index.html');
  expect(report.results.flatMap((r) => r.messages)).toEqual([]);
  const built = await Bun.build({ entrypoints: [`${root}src/web/index.html`], metafile: true });
  const inputs = Object.keys(built.metafile?.inputs ?? {}).map((path) => path.replace(/^.*src\//, ''));
  expect(inputs.toSorted()).toEqual(['kit/client.ts', 'web/index.html', 'web/main.ts', 'web/styles.css']);
});

test('bun-app keeps the names a static site keeps for a year', () => {
  const kept = (path: string) => new RegExp(HASHED_NAME).test(path) && !new RegExp(WORD_NAME).test(path);
  const parts = ['96ry3rq5', '58fabwdc', '0a1b2c3d4e5f6071', '0a1b2c3d4e5f607', '400latin', '1280x720', '2026abcd', '1dec2026', 'DiwrgTda', 'A1b2C3d4', 'v2', '12345678', 'abcdefgh', 'a1b2c3d4e'];
  for (const part of parts) {
    for (const name of [`main-${part}.js`, `main.${part}.js`, `main-${part}.js.map`, `v2.${part}.css`, `${part}.js`, `main_${part}.js`, `main-${part}`, `main-${part}-x.js`]) {
      expect([name, hasHash(`/assets/${name}`)]).toEqual([name, kept(`/assets/${name}`)]);
    }
  }
});

test("the migrations of bun-app, and those a package gives it, pass its check", async () => {
  for (const [dir, count] of [['templates/bun-app/migrations', 2], ['packages/files/migrations', 1]] as const) {
    expect([dir, await checkMigrations(new URL(`../${dir}`, import.meta.url).pathname)]).toEqual([dir, { count, findings: [] }]);
  }
});

test("bun-app's outgoing client reads the hosts the manifest parser accepts", async () => {
  const toml = 'schema = 1\n[network]\noutbound = ["api.example.com", "*.example.org", "files.example.net:8443"]\n';
  const parsed = parseAppManifest(toml);
  if ('errors' in parsed) throw new Error('invalid app.toml');
  expect(outboundHosts(toml)).toEqual([...(parsed.manifest.network?.outbound ?? [])]);
});

test('the static-site template declares kind = static, asks for no SPA fallback and has valid HTML', async () => {
  const { manifest: app } = await manifest('static-site');
  expect(app.kind).toBe('static');
  expect(app.static).toEqual({ dir: 'dist', spa: false });

  const standalone = renderStandalone(app, { namespace: 'demo', appName: 'site' });
  expect(standalone.objects).toEqual([]);
  expect(standalone.staticSite).toEqual({ dir: 'dist', spa: false, hosts: ['site.example.com'] });

  const pkg = JSON.parse(await read('static-site', 'package.json')) as {
    dependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };
  expect(pkg.dependencies ?? {}).toEqual({});
  expect(pkg.scripts?.['build']).toBe('bun scripts/build.ts');

  const html = await read('static-site', 'src/index.html');
  const validator = new HtmlValidate({
    extends: ['html-validate:recommended', 'html-validate:document'],
    rules: {
      'doctype-style': 'off',
      'void-style': 'off',
      'long-title': 'off',
      // Same-origin files need no SRI; anything cross-origin still does.
      'require-sri': ['error', { target: 'crossorigin' }],
    },
  });
  const report = await validator.validateString(html, 'templates/static-site/src/index.html');
  expect(report.results.flatMap((r) => r.messages)).toEqual([]);
});

test('the landing-page template is a Bun service without a package, on the base and the web files of bun-app', async () => {
  const { manifest: app } = await manifest('landing-page');
  // Closed until its owner opens it (src/brand.ts), so without a host.
  expect(app).toEqual({ schema: 1, kind: 'service' });
  const pkg = JSON.parse(await read('landing-page', 'package.json')) as Record<string, unknown>;
  expect(pkg['dependencies']).toBeUndefined();
  // A copy until the kit ships it as a package; its tests are bun-app's.
  expect(await read('landing-page', 'src/kit/web.ts')).toBe(await read('bun-app', 'src/kit/web.ts'));

  const containerfile = await read('landing-page', 'Containerfile');
  const bases = (file: string) => [...file.matchAll(/^FROM (\S+)/gm)].map((match) => match[1]);
  expect(new Set(bases(containerfile))).toEqual(new Set(bases(await read('bun-app', 'Containerfile'))));
  expect(containerfile).toEndWith('ENTRYPOINT ["/usr/local/bin/bun"]\nCMD ["src/server.ts"]\n');
  expect(containerfile.slice(containerfile.lastIndexOf('FROM ')).split('\n').filter((line) => line.startsWith('COPY '))).toEqual([
    'COPY --chown=0:0 --chmod=0444 package.json ./',
    'COPY --chown=0:0 src ./src',
    'COPY --from=pages --chown=0:0 /app/dist ./dist',
  ]);
  expect(containerfile).toContain('USER 1000:1000');
  const dockerignore = (await read('landing-page', '.dockerignore')).split('\n');
  for (const entry of ['.git', '.env*', 'node_modules', '**/*.test.ts']) expect(dockerignore).toContain(entry);
});

test('the pages of landing-page are valid HTML', async () => {
  const validator = new HtmlValidate({ extends: ['html-validate:recommended', 'html-validate:document'], rules: { 'doctype-style': 'off', 'void-style': 'off', 'long-title': 'off', 'require-sri': ['error', { target: 'crossorigin' }] } });
  const site = new URL('../templates/landing-page/site', import.meta.url).pathname;
  const pages = await Array.fromAsync(new Bun.Glob('**/*.html').scan(site));
  expect(pages).toHaveLength(7);
  for (const page of pages) {
    const report = await validator.validateString(await Bun.file(`${site}/${page}`).text(), page);
    expect([page, report.results.flatMap((r) => r.messages)]).toEqual([page, []]);
  }
});

test('the static-site build writes where the manifest parser says the platform uploads from', () => {
  // The template reads app.toml itself: @loopfactory/manifest is not on npm, so a copy could not install it.
  for (const table of ['', '[static]\n', '[static]\nspa = true\n', '[static]\ndir = "public"\n', 'static = { dir = "web/out" }\n']) {
    const toml = `schema = 1\nkind = "static"\n${table}`;
    const parsed = parseAppManifest(toml);
    if ('errors' in parsed) throw new Error(`invalid app.toml:\n${toml}`);
    expect(staticDir(toml)).toBe(parsed.manifest.static?.dir ?? '(missing)');
  }
});

test('each template codemod is valid, and what it points to is in the template', async () => {
  const names = await Array.fromAsync(new Bun.Glob('*.json').scan(new URL('../codemods', import.meta.url).pathname));
  expect(names).not.toEqual([]);
  for (const name of names) {
    const text = await Bun.file(new URL(`../codemods/${name}`, import.meta.url)).text();
    const { template } = JSON.parse(text) as { template: string };
    expect(name).toStartWith(`${template}-`);
    const codemod = parseCodemod(name, text, template);
    if (typeof codemod !== 'object') throw new Error(codemod);
    const targets = [...codemod.renames.map(({ to }) => to), ...codemod.replacements.flatMap(({ in: dirs, to }) => dirs.map((dir) => dir + to))];
    for (const target of targets) expect(await Bun.file(new URL(`../templates/${template}/${target}`, import.meta.url)).exists()).toBe(true);
  }
});
