import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { promises as fs } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, open, rename, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mountedText } from "./mounted-file.ts";

const MAX = 64 * 1024;
const PAGE = 4096;
/** Each piece differs, so half of a value, or two mixed, is no other value. */
const value = (change: number, length = 60_000) => `${change}:`.repeat(length).slice(0, length - 1) + ".";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bun-app-mounted-"));
  file = join(dir, "password");
});
afterEach(() => rm(dir, { recursive: true }));

const read = (path = file) => mountedText(path, MAX, (why) => new Error(why));
/** A change as Kata's agent makes it: the old directory goes, the link leads to the new one, and then its file is made and grows. */
async function change(to: number, text: string, { gone = 0, empty = 0, page = 0 } = {}) {
  await rm(join(dir, `..${to - 1}`), { recursive: true, force: true });
  await Bun.sleep(gone);
  await rm(join(dir, "..data"), { force: true });
  await symlink(`..${to}`, join(dir, "..data"));
  await mkdir(join(dir, `..${to}`));
  const made = await open(join(dir, `..${to}`, "password"), "w");
  await Bun.sleep(empty);
  for (let at = 0; at < text.length; at += PAGE) {
    await made.write(text.slice(at, at + PAGE));
    if (page > 0) await Bun.sleep(page);
  }
  await made.close();
}
const mount = async () => {
  await symlink("..data/password", file);
  await change(0, value(0));
};

test.each([
  ["missing", { gone: 60 }, 32],
  ["empty", { empty: 60 }, 32],
  ["short", { page: 5 }, 60_000],
])("a file that is %s for a moment is waited for", async (_, slow, length) => {
  await mount();
  expect(await read()).toBe(value(0));
  const changing = change(1, value(1, length), slow);
  // In the middle of it.
  await Bun.sleep(30);
  expect(await read()).toBe(value(1, length));
  await changing;
});

test("read all the time during changes, it is always one value or the other", async () => {
  await mount();
  let now = 0;
  let on = true;
  const texts = new Set<string>();
  const reading = Array.from({ length: 4 }, async () => {
    while (on) texts.add(await read());
  });
  while (now < 10) {
    now += 1;
    await change(now, value(now), { page: now % 2 === 0 ? 0 : 10 });
    // Longer than the reader takes for a change.
    await Bun.sleep(200);
  }
  on = false;
  await Promise.all(reading);
  // Which ones it sees is a matter of time, on a busy machine not each.
  expect([...texts].filter((text) => text !== value(parseInt(text)))).toEqual([]);
  expect(texts.size).toBeGreaterThan(1);
  expect(await read()).toBe(value(10));
});

test("a machine that stands still in the middle of a write does not make it whole", async () => {
  await Bun.write(file, "");
  const writing = await open(file, "w");
  await writing.write(value(1, PAGE));
  const reading = read();
  await Bun.sleep(20);
  Bun.sleepSync(2_500);
  await Bun.sleep(1);
  await writing.write("the end");
  await writing.close();
  expect(await reading).toBe(`${value(1, PAGE)}the end`);
}, 20_000);

test("an app that is busy waits for longer, it does not refuse", async () => {
  await Bun.write(file, "one");
  let on = true;
  const busy = (async () => {
    while (on) {
      Bun.sleepSync(40);
      await new Promise((next) => setImmediate(next));
    }
  })();
  expect(await read()).toBe("one");
  on = false;
  await busy;
});

test("one that was found whole is not waited for again, until it changes", async () => {
  await Bun.write(file, "one");
  await read();
  const opened = spyOn(fs, "open");
  try {
    for (let i = 1; i <= 5; i += 1) {
      expect(await read()).toBe("one");
      expect(opened).toHaveBeenCalledTimes(i);
    }
    await Bun.write(file, "two");
    expect(await read()).toBe("two");
    expect(opened.mock.calls.length).toBeGreaterThan(6);
  } finally {
    opened.mockRestore();
  }
});

test("one that its reader may not open yet is waited for, and refused if that stays so", async () => {
  await Bun.write(file, "one");
  await chmod(file, 0);
  const reading = read();
  await Bun.sleep(60);
  await chmod(file, 0o400);
  expect(await reading).toBe("one");
  await chmod(file, 0);
  await expect(read()).rejects.toThrow("cannot be read (EACCES)");
}, 20_000);

test("one that goes while it is read is missing", async () => {
  await Bun.write(file, "one");
  const reading = read();
  await Bun.sleep(50);
  await rm(file);
  await expect(reading).rejects.toThrow("cannot be read (ENOENT)");
}, 20_000);

test("one that comes at the last moment is still read to its end", async () => {
  await Bun.write(file, "one");
  let looks = 0;
  const real = fs.open.bind(fs);
  const opened = spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    looks += 1;
    if (looks < 148) throw Object.assign(new Error("gone"), { code: "ENOENT" });
    return real(...args);
  });
  try {
    expect(await read()).toBe("one");
  } finally {
    opened.mockRestore();
  }
}, 20_000);

test("one that grows while its time stands still is not whole", async () => {
  const at = new Date(1_700_000_000_000);
  await Bun.write(file, "0");
  const growing = (async () => {
    for (let i = 1; i <= 30; i += 1) {
      await appendFile(file, `,${i}`);
      await utimes(file, at, at);
      await Bun.sleep(10);
    }
  })();
  await Bun.sleep(20);
  expect(await read()).toEndWith(",30");
  await growing;
});

test("a file that grew between the reading and the look at its size is not whole", async () => {
  await Bun.write(file, "half");
  const real = fs.open.bind(fs);
  let first = true;
  const opened = spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const handle = await real(...args);
    if (!first) return handle;
    first = false;
    const stat = handle.stat.bind(handle);
    handle.stat = (async () => {
      // Meanwhile it is written to its end, and another reader finds it whole.
      await appendFile(file, " and half");
      await read();
      return stat();
    }) as typeof handle.stat;
    return handle;
  });
  try {
    expect(await read()).toBe("half and half");
  } finally {
    opened.mockRestore();
  }
});

test("a time from a clock that is ahead does not lock the file", async () => {
  await Bun.write(file, "one");
  const later = new Date(Date.now() + 3_600_000);
  await utimes(file, later, later);
  expect(await read()).toBe("one");
});

test("one that is replaced whole is the old or the new one", async () => {
  await Bun.write(file, "one");
  expect(await read()).toBe("one");
  await Bun.write(`${file}.new`, "two");
  await rename(`${file}.new`, file);
  expect(await read()).toBe("two");
});

test("one that stays away or cannot be read is refused, and says which", async () => {
  await expect(read()).rejects.toThrow("cannot be read (ENOENT)");
  await expect(read(dir)).rejects.toThrow("cannot be read (EISDIR)");
}, 20_000);

test("one that never rests is refused", async () => {
  await Bun.write(file, "x");
  let on = true;
  const writing = (async () => {
    while (on) await appendFile(file, "x");
  })();
  await expect(read()).rejects.toThrow("is being written to");
  on = false;
  await writing;
}, 20_000);

test("no more is read than allowed", async () => {
  await Bun.write(file, "x".repeat(MAX));
  expect(await read()).toHaveLength(MAX);
  await Bun.write(file, "x".repeat(MAX * 3));
  await expect(read()).rejects.toThrow(`is larger than ${MAX} bytes`);
});
