/**
 * The footer text a person reads while a claim is held.
 */
import { describe, expect, it } from "vitest";
import { formatCountdown, renderLeaseStatus } from "./status.ts";
import type { Lease } from "./types.ts";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const lease = {
  issueId: "wg-7",
  expiresAt: "2026-12-03T12:04:59.000Z",
} as Lease;

describe("the status bar", () => {
  it("counts down, and never below zero", () => {
    expect(formatCountdown(299_000)).toBe("4:59");
    expect(formatCountdown(-5_000)).toBe("0:00");
  });

  it("shows the claim alone when nothing else is known", () => {
    expect(renderLeaseStatus(lease, NOW)).toBe("⛏ wg-7 · 4:59");
  });

  it("adds the phase and the executor when they are known", () => {
    expect(
      renderLeaseStatus(lease, NOW, { phase: "reviewing", executorId: "sub" }),
    ).toBe("⛏ wg-7 · 4:59 · reviewing · sub");
  });
});
