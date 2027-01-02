#!/usr/bin/env bun
import { stat } from "node:fs/promises";
import { check, NOT_SEEN } from "./check.ts";
import { init } from "./init.ts";
import type { Answer, Said } from "./rules.ts";

const USAGE = `usage: lf init [dir]            writes app.toml once and says what the app still needs
       lf check [dir] [--json]  everything a push would fail on, and advice

dir is the repository, . by default. Both work on this machine alone, send
nothing, and never open a .env file.
Exit code: 0 no faults (init: done), 1 faults, 2 wrong use.`;

/** Words that are planned, so nobody looks for a mistake of their own. */
const LATER = new Set(["login", "status", "preview"]);

interface Output {
  out(text: string): void;
  err(text: string): void;
}

/** Runs `lf` and returns its exit code. */
export async function runCli(args: readonly string[], { out, err }: Output): Promise<number> {
  const [command = "", ...rest] = args;
  if (args.some((arg) => arg === "--help" || arg === "-h")) {
    out(USAGE);
    return 0;
  }
  if (LATER.has(command)) {
    err(`lf ${command} does not exist yet. There are lf init and lf check; to go live, push.`);
    return 2;
  }
  const json = command === "check" && rest.includes("--json");
  const dirs = rest.filter((arg) => !(json && arg === "--json"));
  const [dir = "."] = dirs;
  if (!["init", "check"].includes(command) || dirs.length > 1 || dir.startsWith("-")) {
    err(USAGE);
    return 2;
  }
  if (!(await stat(dir).catch(() => undefined))?.isDirectory()) {
    err(`${dir}: no such directory`);
    return 2;
  }
  if (command === "check") {
    const answer = await check(dir);
    out(json ? JSON.stringify(answer, null, 2) : plain(answer));
    return answer.ok ? 0 : 1;
  }
  for (const { file, text } of await init(dir)) {
    out(text === undefined ? `${file} is there already and stays as it is.\n` : `Wrote ${file}:\n\n${text.replaceAll(/^(?=.)/gm, "  ")}`);
  }
  out(`${plain(await check(dir))}\n\nNo file shows these:\n${NOT_SEEN.map((line) => `- ${line}`).join("\n")}\n\nChange the code, then run lf check until it finds no faults.`);
  return 0;
}

function plain({ faults, hints }: Answer): string {
  const several = new Set([...faults, ...hints].map(({ app }) => app)).size > 1;
  const line = ({ rule, app, file, line: at, message, fix }: Said): string => {
    const where = file === undefined ? (several ? `${app}: ` : "") : `${file}${at === undefined ? "" : `:${at}`}: `;
    return `- ${where}${message} (${rule})${fix === undefined ? "" : `\n  Fix: ${fix}`}`;
  };
  const part = (title: string, said: readonly Said[]) => (said.length === 0 ? [] : [`${title}\n${said.map(line).join("\n")}`]);
  return [...(faults.length === 0 ? ["No faults."] : part(`${faults.length} ${faults.length === 1 ? "fault" : "faults"}:`, faults)), ...part("To look at, not certain:", hints)].join("\n\n");
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2), { out: (text) => console.log(text), err: (text) => console.error(text) });
}
