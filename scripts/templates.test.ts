import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import { HtmlValidate } from 'html-validate';
import { parseAppManifest, renderStandalone } from '../packages/manifest/src/index.ts';
import { buildStaticSite } from '../templates/static-site/scripts/build.ts';

/** The templates that are wasmCloud components: Rust at the root, the UI in web/. */
const components = ['wasm-app', 'portal'] as const;
const allTemplates = ['wasm-app', 'portal', 'bun-app', 'static-site'] as const;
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

for (const template of components) {
  test(`the ${template} build names the component its Cargo.toml builds`, async () => {
    const name = (await read(template, 'Cargo.toml')).match(/^name = "([^"]+)"$/m)?.[1] ?? '(missing)';
    const wash = await read(template, '.wash/config.yaml');
    expect(wash).toContain(`component_path: target/wasm32-wasip2/release/${name.replaceAll('-', '_')}.wasm`);
  });
}

test('the component templates share one Rust toolchain, the one CI pins', async () => {
  // CI pins the sha256 of one channel manifest for every template.
  expect(await read('portal', 'rust-toolchain.toml')).toBe(await read('wasm-app', 'rust-toolchain.toml'));
});

test('the component templates share the gate configs and the lint set', async () => {
  // The kit files below carry #[expect]s: a template without the same lints
  // would fail them as unfulfilled expectations.
  for (const file of ['clippy.toml', 'rustfmt.toml', '.config/nextest.toml']) {
    expect(await read('portal', file)).toBe(await read('wasm-app', file));
  }
  const lints = (toml: string) => toml.slice(toml.indexOf('[workspace.lints.rust]'), toml.indexOf('\n[lints]'));
  const portal = lints(await read('portal', 'Cargo.toml'));
  expect(portal).toContain('allow_attributes_without_reason = "deny"');
  expect(lints(await read('wasm-app', 'Cargo.toml'))).toBe(portal);
});

test('the kit traits and fakes are the same in both component templates', async () => {
  // A copy until the kit ships them as one crate; change both together.
  for (const file of ['src/kit/mod.rs', 'src/kit/stream.rs', 'src/kit/fake.rs']) {
    expect(await read('portal', file)).toBe(await read('wasm-app', file));
  }
});

test('the browser journeys share their guard and harness in both component templates', async () => {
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

test('the portal asks for the platform capabilities and the chat store, and its world imports only WASI and NATS', async () => {
  const { manifest: app } = await manifest('portal');
  expect(app.capabilities).toEqual({
    platform: ['identity', 'delivery', 'insight'],
    keyvalue: { buckets: ['chat-state'] },
    messaging: { streams: ['chat'] },
  });
  expect(app.call ?? []).toEqual([]);
  const imports = [...(await read('portal', 'wit/world.wit')).matchAll(/^\s*import ([^;]+);/gm)].map((m) => m[1]);
  expect(imports.filter((name) => !name?.startsWith('wasi:'))).toEqual([
    'wasmcloud:nats/core@0.1.4',
    'wasmcloud:nats/kv@0.1.4',
    'wasmcloud:nats/jetstream@0.1.4',
  ]);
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

test('the portal dev grant is the subjects of its platform capabilities and the chat', async () => {
  const { manifest: app } = await manifest('portal');
  const grant = (app.capabilities?.platform ?? []).map((name) => `lf.cap.${name}.v1.>`).join(',');
  const wash = await read('portal', '.wash/config.yaml');
  expect(wash).toContain(`subject-allow: ${grant},chat.>\n`);
  expect(wash).toContain('stream-allow: chat\n');
  expect(wash).toContain('bucket-allow: chat-state\n');
});

test('the component templates vendor the same wasmcloud:nats WIT', async () => {
  const file = 'wit/deps/wasmcloud-nats-0.1.4/world.wit';
  expect(await read('portal', file)).toBe(await read('wasm-app', file));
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
  // only there. The product is the component's Rust and the web's src/
  // outside src/dev/ (the demo build's fixture responder) and the tests.
  // test/no-fake.ts checks the built component and web/dist the same way.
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

test('the bun-app template is a zero-dependency Bun service with scale-to-zero and a hardened Containerfile', async () => {
  const { manifest: app } = await manifest('bun-app');
  expect(app.kind).toBe('service');
  expect(app.scaling).toEqual({ scale_to_zero: true, idle_seconds: 300, min_replicas: 0 });

  const pkg = JSON.parse(await read('bun-app', 'package.json')) as {
    dependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };
  expect(pkg.dependencies ?? {}).toEqual({});
  expect(pkg.scripts?.['start']).toBe('bun src/server.ts');
  expect(pkg.scripts?.['test']).toBe('bun test');

  const containerfile = await read('bun-app', 'Containerfile');
  expect(containerfile).toMatch(/^FROM oven\/bun:[0-9]+\.[0-9]+\.[0-9]+-slim(?:@sha256:[0-9a-f]{64})?$/m);
  expect(containerfile).not.toContain(':latest');
  expect(containerfile).toContain('COPY --chown=0:0 --chmod=0444 package.json ./package.json');
  expect(containerfile).toContain('COPY --chown=0:0 --chmod=0444 src/server.ts ./src/server.ts');
  expect(containerfile).not.toContain('server.test.ts');
  expect(containerfile).toContain('USER 1000:1000');
  expect(containerfile).toContain('TMPDIR=/tmp');

  const dockerignore = await read('bun-app', '.dockerignore');
  expect(dockerignore).toContain('.git');
  expect(dockerignore).toContain('node_modules');
  expect(dockerignore).toContain('*.test.ts');
});

test('the static-site template declares kind = static, validates HTML, and builds cleanly to dist/', async () => {
  const { manifest: app } = await manifest('static-site');
  expect(app.kind).toBe('static');
  expect(app.static).toEqual({ dir: 'dist', spa: true });

  const standalone = renderStandalone(app, { namespace: 'demo', appName: 'site' });
  expect(standalone.objects).toEqual([]);
  expect(standalone.staticSite).toEqual({ dir: 'dist', spa: true, hosts: ['site.example.com'] });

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

  const tempProject = await mkdtemp(join(tmpdir(), 'lf-static-site-'));
  try {
    const templateRoot = fileURLToPath(new URL('../templates/static-site', import.meta.url));
    await cp(join(templateRoot, 'src'), join(tempProject, 'src'), { recursive: true });
    const built = await buildStaticSite(tempProject);
    expect(built.outDir).toBe(join(tempProject, 'dist'));
    expect(built.files).toEqual(['index.html', 'styles.css']);
    expect(await Bun.file(join(built.outDir, 'index.html')).text()).toContain('Fast, static, zero pods.');
    expect(await Bun.file(join(built.outDir, 'styles.css')).text()).toContain('color-scheme: light dark;');

    // Guard against unsafe outDir targets before rm.
    for (const badOutDir of ['', '/', tempProject, '..', join(tempProject, 'src'), join(tempProject, 'src', 'sub')]) {
      await expect(buildStaticSite(tempProject, badOutDir)).rejects.toThrow('static-site build refused');
    }
  } finally {
    await rm(tempProject, { recursive: true, force: true });
  }
});
