import { expect, test } from 'bun:test';
import { fetchKit, gitEnv, parseCodemod } from './source.ts';

const commit = 'a'.repeat(40);

test('the kit is fetched from its own repository only', async () => {
  expect(await fetchKit({ repository: 'someone/fork', commits: [commit], network: true, env: {} })).toBe(
    "someone/fork is not the kit's repository (Nielshen/loopfactory-kit); a template is fetched from there only",
  );
});

test('the kit is fetched at a full commit only, never a branch or a tag', async () => {
  for (const rev of ['main', 'v0.2.0', 'abc123', `${commit}0`])
    expect(await fetchKit({ repository: 'Nielshen/loopfactory-kit', commits: [commit, rev], network: true, env: {} })).toBe(
      `${rev} is not a full commit; a template is fetched at a pinned commit only`,
    );
});

test('nothing is fetched unless the caller allows the network', async () => {
  expect(await fetchKit({ repository: 'Nielshen/loopfactory-kit', commits: [commit], network: false, env: {} })).toBe(
    'the kit is fetched only when the caller allows the network',
  );
});

test('a test fetches nothing without LOOPFACTORY_NETWORK=1', async () => {
  expect(process.env.LOOPFACTORY_NETWORK).not.toBe('1');
  expect(await fetchKit({ repository: 'Nielshen/loopfactory-kit', commits: [commit], network: true, env: {} })).toBe(
    'a test fetches from the network only with LOOPFACTORY_NETWORK=1',
  );
});

test("git gets none of the caller's GIT_* variables and no user or system config", () => {
  const env = gitEnv({
    PATH: '/bin',
    HTTPS_PROXY: 'http://proxy',
    GIT_DIR: '/elsewhere',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.https://evil/.insteadOf',
    GIT_CONFIG_PARAMETERS: "'core.fsmonitor'='touch /tmp/x'",
    GIT_SSH_COMMAND: 'x',
  });
  expect(env).toEqual({
    PATH: '/bin',
    HTTPS_PROXY: 'http://proxy',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  });
});

test('a codemod is data: renames and replacements inside the copy only', () => {
  expect(parseCodemod('demo-1-x.json', '{"template":"demo","version":"1","renames":[{"from":"a","to":"../b"}]}', 'demo')).toBe(
    'codemods/demo-1-x.json: the rename "a" to "../b" is not a move inside the copy',
  );
  expect(
    parseCodemod('demo-1-x.json', '{"template":"demo","version":"1","replacements":[{"in":["/etc"],"from":"a","to":"b"}]}', 'demo'),
  ).toBe('codemods/demo-1-x.json: a replacement names a directory outside the copy');
  expect(parseCodemod('demo-1-x.json', '{"template":"other","version":"1"}', 'demo')).toBe(
    'codemods/demo-1-x.json: template is not demo',
  );
  expect(parseCodemod('demo-1-x.json', '{"template":"demo","version":"1"}', 'demo')).toEqual({
    name: 'demo-1-x.json',
    template: 'demo',
    version: '1',
    renames: [],
    replacements: [],
  });
});
