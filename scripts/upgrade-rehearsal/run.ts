#!/usr/bin/env bun
/**
 * The upgrade rehearsal (the console plan, section 7.3): a template change
 * that would hurt a customer's copy fails here, before it is released.
 *
 * 1. Copy the portal template at the previous release (`--from`), as a
 *    customer's copy with its `kit.lock`.
 * 2. Apply the fixed customisations of `customisations/*.json`: a brand,
 *    a token override, a navigation item, a new screen, a changed text.
 * 3. `lf-kit update` the copy to the new version (`--to`).
 * 4. Require no conflict, every customisation still there, and a green
 *    `lf-kit verify`.
 *
 *   bun scripts/upgrade-rehearsal/run.ts [--from <rev>] [--to <rev>] [--keep]
 *
 * Until the kit tags releases, the previous release is the commit the
 * change starts from: `--from` defaults to the merge base with origin/main,
 * or to HEAD's first parent on main and in CI (a pull request's merge
 * commit, or the push to main). `--to` defaults to HEAD; uncommitted
 * changes are not rehearsed. Reads git objects of this repository only; no
 * network.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CopyError, inside, readCopyFile } from '../../packages/kit-update/src/fs.ts';
import { localRepo, readSnapshot, resolveCommit, run } from '../../packages/kit-update/src/source.ts';
import { createCopy, updateCopy } from '../../packages/kit-update/src/update.ts';
import { verifyCopy } from '../../packages/kit-update/src/verify.ts';

const TEMPLATE = 'portal';
const PATH = `templates/${TEMPLATE}`;
const HERE = dirname(new URL(import.meta.url).pathname);

type Edit =
  | { readonly file: string; readonly find: string; readonly replace: string }
  | { readonly file: string; readonly append: string }
  | { readonly file: string; readonly create: string };

interface Customisation {
  readonly name: string;
  readonly description: string;
  readonly edits: readonly Edit[];
}

async function customisations(): Promise<Customisation[]> {
  const dir = join(HERE, 'customisations');
  const names = (await readdir(dir)).filter((name) => name.endsWith('.json')).toSorted();
  return Promise.all(
    names.map(async (name) => {
      const value = JSON.parse(await readFile(join(dir, name), 'utf8')) as Omit<Customisation, 'name'>;
      return { name, ...value };
    }),
  );
}

/** Applies `custom` to the copy in `root`; a string says which edit no longer fits the previous release. */
async function apply(root: string, custom: Customisation): Promise<string | undefined> {
  for (const edit of custom.edits) {
    const text = await readCopyFile(root, edit.file);
    const target = await inside(root, edit.file);
    if ('create' in edit) {
      if (text !== undefined) return `${custom.name}: ${edit.file} exists already`;
      await Bun.write(target, edit.create);
    } else if (text === undefined) return `${custom.name}: ${edit.file} is missing`;
    else if ('append' in edit) await writeFile(target, text + edit.append);
    else {
      if (text.split(edit.find).length !== 2)
        return `${custom.name}: the text to replace is not in ${edit.file} exactly once; update the customisation to the previous release`;
      await writeFile(target, text.replace(edit.find, () => edit.replace));
    }
  }
  return undefined;
}

/** Whether each edit of `custom` is still in the copy after the update. */
async function survived(root: string, custom: Customisation): Promise<string[]> {
  const lost: string[] = [];
  for (const edit of custom.edits) {
    const text = (await readCopyFile(root, edit.file)) ?? '';
    const kept = 'create' in edit ? text === edit.create : text.includes('append' in edit ? edit.append : edit.replace);
    if (!kept) lost.push(`${custom.name}: the update lost the change to ${edit.file}`);
  }
  return lost;
}

async function defaultFrom(repo: ReturnType<typeof localRepo>, to: string): Promise<string> {
  const main = await resolveCommit(repo, 'origin/main').catch(() => undefined);
  if (main !== undefined) {
    const base = await run(['git', ...repo.args, 'merge-base', to, main], { env: repo.env });
    const commit = new TextDecoder().decode(base.stdout).trim();
    if (base.code === 0 && commit !== to) return commit;
  }
  return resolveCommit(repo, `${to}^1`);
}

function flag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
}

async function main(args: readonly string[]): Promise<number> {
  const repo = localRepo(join(HERE, '../..'), process.env);
  const to = await resolveCommit(repo, flag(args, '--to') ?? 'HEAD');
  const fromRev = flag(args, '--from');
  const from = fromRev === undefined ? await defaultFrom(repo, to) : await resolveCommit(repo, fromRev);
  console.log(`rehearsal: ${TEMPLATE} at ${from.slice(0, 12)}, customised, updated to ${to.slice(0, 12)}`);

  const base = await readSnapshot(repo, { commit: from, path: PATH, template: TEMPLATE });
  if (typeof base === 'string') throw new Error(`the previous release: ${base}`);
  const next = await readSnapshot(repo, { commit: to, path: PATH, template: TEMPLATE });
  if (typeof next === 'string') throw new Error(`the new version: ${next}`);

  const work = await mkdtemp(join(tmpdir(), 'lf-kit-rehearsal-'));
  const dir = join(work, TEMPLATE);
  const problems: string[] = [];
  try {
    await createCopy({ dir, snapshot: base });
    const customs = await customisations();
    for (const custom of customs) {
      const problem = await apply(dir, custom);
      if (problem !== undefined) problems.push(problem);
      else console.log(`customised: ${custom.name}: ${custom.description}`);
    }
    if (problems.length === 0) {
      const result = await updateCopy({ dir, base, next, env: process.env });
      if (typeof result === 'string') problems.push(`update: ${result}`);
      else {
        for (const note of result.notes) console.log(`note: ${note}`);
        for (const { path, action, note } of result.outcomes)
          if (action !== 'updated' && action !== 'added') console.log(`${action.padEnd(8)} ${path}${note === undefined ? '' : `: ${note}`}`);
        for (const path of result.conflicts) problems.push(`update: a conflict in ${path}`);
        for (const custom of customs) problems.push(...(await survived(dir, custom)));
        const verified = await verifyCopy(dir);
        if (typeof verified === 'string') problems.push(`verify: ${verified}`);
        else problems.push(...verified.problems.map((problem) => `verify: ${problem}`));
      }
    }
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    problems.push(error.message);
  } finally {
    if (args.includes('--keep')) console.log(`kept: ${dir}`);
    else await rm(work, { recursive: true, force: true });
  }
  for (const problem of problems) console.error(`rehearsal: ${problem}`);
  if (problems.length > 0) {
    console.error('rehearsal: failed: this template change would hurt a customised copy');
    console.error(
      'rehearsal: a change that must touch a line a customer typically edits (or its neighbour) ships a template codemod (codemods/README.md); only a customisation that no longer fits the previous release is moved in customisations/',
    );
    return 1;
  }
  console.log('rehearsal: no conflict, every customisation kept, lf-kit verify green');
  return 0;
}

process.exit(await main(process.argv.slice(2)));
