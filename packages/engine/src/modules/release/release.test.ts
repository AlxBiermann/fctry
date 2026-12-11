import type { ReleaseStatus } from "@fctry/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tasksModule } from "../tasks/index.ts";
import { fixture } from "../tasks/test-helpers.ts";
import type { Fixture } from "../tasks/test-helpers.ts";
import { CHECK_INTERVAL_MS, RETRY_INTERVAL_MS, createReleaseModule } from "./index.ts";

let f: Fixture | null = null;

afterEach(async () => {
  await f?.cleanup();
  f = null;
});

async function setUp(fetchLatest: () => Promise<string>) {
  let time = 1_000_000;
  const fake = vi.fn(fetchLatest);
  const created = await fixture([tasksModule, createReleaseModule(fake, () => time)]);
  f = created;
  const status = (input: { force?: boolean } = {}) =>
    created.call<ReleaseStatus>("release.status", input);
  const advance = (ms: number) => {
    time += ms;
  };
  return { f: created, fake, status, advance };
}

describe("release.status", () => {
  it("reports a newer release and asks the registry again only after a day", async () => {
    const { f, fake, status, advance } = await setUp(() => Promise.resolve("99.0.0"));
    expect(await status()).toEqual({
      current: f.engine.version,
      latest: "99.0.0",
      updateAvailable: true,
      checkedAt: "1970-01-01T00:16:40.000Z",
      checking: true,
    });
    await status();
    expect(fake).toHaveBeenCalledTimes(1);
    advance(CHECK_INTERVAL_MS - 1);
    await status();
    expect(fake).toHaveBeenCalledTimes(1);
    advance(1);
    await status();
    expect(fake).toHaveBeenCalledTimes(2);
  });

  it("asks the registry at once with force, and keeps the last answer when it fails", async () => {
    let answer = () => Promise.resolve("99.0.0");
    const { fake, status, advance } = await setUp(() => answer());
    await status();
    advance(60_000);
    answer = () => Promise.reject(new Error("offline"));
    expect(await status({ force: true })).toMatchObject({
      latest: "99.0.0",
      checkedAt: "1970-01-01T00:16:40.000Z",
    });
    advance(60_000);
    answer = () => Promise.resolve("99.1.0");
    expect(await status({ force: true })).toMatchObject({
      latest: "99.1.0",
      checkedAt: "1970-01-01T00:18:40.000Z",
    });
    expect(fake).toHaveBeenCalledTimes(3);
  });

  it("keeps quiet when the registry does not answer and retries after the retry interval", async () => {
    const { f, fake, status, advance } = await setUp(() => Promise.reject(new Error("offline")));
    expect(await status()).toEqual({
      current: f.engine.version,
      latest: null,
      updateAvailable: false,
      checkedAt: null,
      checking: true,
    });
    advance(RETRY_INTERVAL_MS - 1);
    await status();
    expect(fake).toHaveBeenCalledTimes(1);
    advance(1);
    await status();
    expect(fake).toHaveBeenCalledTimes(2);
    expect(f.engine.store.errors.list({ resolved: false })).toEqual([]);
  });

  it("asks nothing while the check is off", async () => {
    const { f, fake, status } = await setUp(() => Promise.resolve("99.0.0"));
    await f.call("settings.set", { updateCheck: false });
    expect(await status()).toEqual({
      current: f.engine.version,
      latest: null,
      updateAvailable: false,
      checkedAt: null,
      checking: false,
    });
    await status({ force: true });
    expect(fake).not.toHaveBeenCalled();
  });
});
