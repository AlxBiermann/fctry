import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeLocks, settle } from "./fixtures.ts";
import { elect, electWhileShown } from "./leader.ts";

const LOCK = "fctry-test";

describe("elect", () => {
  it("makes one of two tabs the leader and hands over when it closes", async () => {
    const locks = fakeLocks();
    const leaders: string[] = [];
    const leaveFirst = elect(locks, LOCK, () => leaders.push("first"));
    const leaveSecond = elect(locks, LOCK, () => leaders.push("second"));
    await settle();
    expect(leaders).toEqual(["first"]);

    leaveFirst();
    await settle();
    expect(leaders).toEqual(["first", "second"]);
    leaveSecond();
  });

  it("lets a waiting tab leave without ever becoming the leader", async () => {
    const locks = fakeLocks();
    const leaders: string[] = [];
    const leaveFirst = elect(locks, LOCK, () => leaders.push("first"));
    const leaveSecond = elect(locks, LOCK, () => leaders.push("second"));
    leaveSecond();
    await settle();
    leaveFirst();
    const leaveThird = elect(locks, LOCK, () => leaders.push("third"));
    await settle();
    expect(leaders).toEqual(["first", "third"]);
    leaveThird();
  });

  it("releases a lock granted after the tab left, so the next tab gets it", async () => {
    const locks = fakeLocks({ manual: true });
    const leaders: string[] = [];
    const leaveFirst = elect(locks, LOCK, () => leaders.push("first"));
    locks.deliver();
    await settle();
    const leaveSecond = elect(locks, LOCK, () => leaders.push("second"));
    const leaveThird = elect(locks, LOCK, () => leaders.push("third"));
    leaveFirst();
    await settle();
    // Granted to the second tab, its callback not yet run: the signal no longer withdraws it.
    leaveSecond();
    locks.deliver();
    await settle();
    locks.deliver();
    await settle();
    expect(leaders).toEqual(["first", "third"]);
    leaveThird();
  });

  it("releases the lock when the leader leaves inside onLeader", async () => {
    const locks = fakeLocks();
    const leaders: string[] = [];
    const leaveFirst: () => void = elect(locks, LOCK, () => {
      leaders.push("first");
      leaveFirst();
    });
    const leaveSecond = elect(locks, LOCK, () => leaders.push("second"));
    await settle();
    expect(leaders).toEqual(["first", "second"]);
    leaveSecond();
  });

  it("holds separate elections per name", async () => {
    const locks = fakeLocks();
    const leaders: string[] = [];
    const leaveFirst = elect(locks, "a", () => leaders.push("a"));
    const leaveSecond = elect(locks, "b", () => leaders.push("b"));
    await settle();
    expect(leaders).toEqual(["a", "b"]);
    leaveFirst();
    leaveSecond();
  });

  it("makes every tab the leader without Web Locks", () => {
    const leaders: string[] = [];
    elect(undefined, LOCK, () => leaders.push("only"));
    expect(leaders).toEqual(["only"]);
  });
});

function pageEvent(type: "pagehide" | "pageshow", persisted: boolean): Event {
  const sent = new Event(type);
  Object.defineProperty(sent, "persisted", { value: persisted });
  return sent;
}

describe("electWhileShown", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives the lock up while the page is hidden and stands again once it is restored", async () => {
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    const locks = fakeLocks();
    const log: string[] = [];
    const stop = electWhileShown(
      locks,
      LOCK,
      () => log.push("leads"),
      () => log.push("lost"),
    );
    await settle();
    const leaveOther = elect(locks, LOCK, () => log.push("other leads"));
    await settle();
    expect(log).toEqual(["leads"]);

    page.dispatchEvent(pageEvent("pagehide", true));
    await settle();
    expect(log).toEqual(["leads", "lost", "other leads"]);

    // A normal load's pageshow does nothing; a restore stands in line again, once.
    page.dispatchEvent(pageEvent("pageshow", false));
    page.dispatchEvent(pageEvent("pageshow", true));
    page.dispatchEvent(pageEvent("pageshow", true));
    leaveOther();
    await settle();
    expect(log).toEqual(["leads", "lost", "other leads", "leads"]);

    stop();
    page.dispatchEvent(pageEvent("pagehide", true));
    page.dispatchEvent(pageEvent("pageshow", true));
    await settle();
    expect(log).toEqual(["leads", "lost", "other leads", "leads"]);
  });
});
