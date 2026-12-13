import { describe, expect, it } from "vitest";
import {
  configSchema,
  SCHEDULER_DEFAULTS,
  schedulerPatchSchema,
  settingsPatchSchema,
} from "./config.ts";

describe("config.scheduler", () => {
  it("gives a config written before the scheduler existed its defaults", () => {
    expect(configSchema.parse({ port: 4780 }).scheduler).toEqual({
      maxConcurrentAgents: 5,
      maxRetries: 0,
      autoLaunch: false,
    });
    expect(configSchema.parse({ scheduler: { maxRetries: 2 } }).scheduler).toEqual({
      ...SCHEDULER_DEFAULTS,
      maxRetries: 2,
    });
  });

  it("takes the limits at their bounds and refuses them past", () => {
    const accepted = (scheduler: unknown) => configSchema.safeParse({ scheduler }).success;
    expect(accepted({ maxConcurrentAgents: 1, maxRetries: 0 })).toBe(true);
    expect(accepted({ maxConcurrentAgents: 50, maxRetries: 5 })).toBe(true);
    expect(accepted({ maxConcurrentAgents: 0 })).toBe(false);
    expect(accepted({ maxConcurrentAgents: 51 })).toBe(false);
    expect(accepted({ maxConcurrentAgents: 2.5 })).toBe(false);
    expect(accepted({ maxRetries: -1 })).toBe(false);
    expect(accepted({ maxRetries: 6 })).toBe(false);
    expect(accepted({ autoLaunch: "yes" })).toBe(false);
    expect(accepted({ parallel: 3 })).toBe(false);
  });

  it("patches any part of the scheduler and nothing else", () => {
    expect(settingsPatchSchema.parse({ scheduler: { autoLaunch: true } })).toEqual({
      scheduler: { autoLaunch: true },
    });
    expect(schedulerPatchSchema.safeParse({}).success).toBe(true);
    expect(schedulerPatchSchema.safeParse({ maxRetries: 9 }).success).toBe(false);
    expect(schedulerPatchSchema.safeParse({ retries: 1 }).success).toBe(false);
  });
});
