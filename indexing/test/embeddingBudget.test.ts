import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BudgetError } from "../cloudflare";
import { DEFAULT_DAILY_CHUNK_CAP, DailyCapError, dailyCapFrom, reserveOrStop, restLedger, utcDay } from "../embeddingBudget";
import { sqliteCf } from "./sqlite";

const at = (iso: string) => () => new Date(iso);

describe("embedding ledger", () => {
  it("starts a fresh day with the first reservation", async () => {
    const ledger = restLedger(sqliteCf());
    expect(await ledger.used("2026-11-30")).toBe(0);
    expect(await ledger.reserve("2026-11-30", 50, 100, "2026-11-30T01:00:00Z")).toBe(true);
    expect(await ledger.used("2026-11-30")).toBe(50);
  });

  it("adds up reservations within a day", async () => {
    const ledger = restLedger(sqliteCf());
    for (const n of [50, 30, 20]) expect(await ledger.reserve("2026-11-30", n, 100, "t")).toBe(true);
    expect(await ledger.used("2026-11-30")).toBe(100); // exactly the cap is allowed
  });

  it("refuses a batch that would pass the cap and leaves the count alone", async () => {
    const ledger = restLedger(sqliteCf());
    expect(await ledger.reserve("2026-11-30", 90, 100, "t")).toBe(true);
    expect(await ledger.reserve("2026-11-30", 11, 100, "t")).toBe(false);
    expect(await ledger.used("2026-11-30")).toBe(90);
    expect(await ledger.reserve("2026-11-30", 10, 100, "t")).toBe(true); // a smaller one still fits
  });

  it("refuses a first batch that alone is over the cap, without creating the day", async () => {
    const cf = sqliteCf();
    const ledger = restLedger(cf);
    expect(await ledger.reserve("2026-11-30", 101, 100, "t")).toBe(false);
    expect(cf.db.prepare("SELECT COUNT(*) AS n FROM embedding_budget").get()).toEqual({ n: 0 });
  });

  it("starts again from zero on a new UTC day", async () => {
    const ledger = restLedger(sqliteCf());
    expect(await ledger.reserve("2026-11-30", 100, 100, "t")).toBe(true);
    expect(await ledger.reserve("2026-11-30", 1, 100, "t")).toBe(false);
    expect(await ledger.reserve("2026-12-01", 100, 100, "t")).toBe(true);
    expect(await ledger.used("2026-11-30")).toBe(100);
  });

  it("creates its table once per run, and agrees with the migration", async () => {
    const cf = sqliteCf();
    cf.db.exec(readFileSync(new URL("../../migrations/0004_embedding_budget.sql", import.meta.url), "utf8"));
    const ledger = restLedger(cf);
    await ledger.reserve("2026-11-30", 1, 100, "t");
    await ledger.reserve("2026-11-30", 1, 100, "t");
    expect(cf.statements.filter((s) => s.startsWith("CREATE TABLE")).length).toBe(1);
    expect(await ledger.used("2026-11-30")).toBe(2);
  });
});

describe("reserveOrStop", () => {
  it("counts by the UTC day, so 23:59 and 00:01 UTC are different days", async () => {
    const ledger = restLedger(sqliteCf());
    await reserveOrStop({ ledger, cap: 10, now: at("2026-11-30T23:59:00Z") }, 10);
    await expect(reserveOrStop({ ledger, cap: 10, now: at("2026-11-30T23:59:30Z") }, 1)).rejects.toThrow(DailyCapError);
    await reserveOrStop({ ledger, cap: 10, now: at("2026-12-01T00:01:00Z") }, 10);
    expect(await ledger.used("2026-12-01")).toBe(10);
  });

  it("throws a BudgetError naming what was used, so the run pauses rather than fails", async () => {
    const ledger = restLedger(sqliteCf());
    const cap = { ledger, cap: 100, now: at("2026-11-30T12:00:00Z") };
    await reserveOrStop(cap, 95);
    const err = await reserveOrStop(cap, 10).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BudgetError);
    expect(err).toMatchObject({ used: 95, cap: 100, message: "Daily embedding cap reached: 95 of 100 used today" });
  });

  it("refuses a range bigger than the whole cap with a message saying so", async () => {
    const cf = sqliteCf();
    await expect(reserveOrStop({ ledger: restLedger(cf), cap: 100 }, 101)).rejects.toThrow(/more than the whole daily embedding cap of 100/);
    expect(cf.statements).toEqual([]);
  });

  it("reserves nothing for an empty batch", async () => {
    const cf = sqliteCf();
    await reserveOrStop({ ledger: restLedger(cf), cap: 100 }, 0);
    expect(cf.statements).toEqual([]);
  });
});

describe("dailyCapFrom", () => {
  it("defaults, and rejects anything but a positive whole number", () => {
    expect(dailyCapFrom(undefined)).toBe(DEFAULT_DAILY_CHUNK_CAP);
    expect(dailyCapFrom(" ")).toBe(3000);
    expect(dailyCapFrom("2500")).toBe(2500);
    for (const bad of ["0", "-5", "1.5", "lots"]) expect(() => dailyCapFrom(bad)).toThrow(/DAILY_CHUNK_CAP/);
  });

  it("names days in UTC", () => {
    expect(utcDay(new Date("2026-11-30T17:30:00-07:00"))).toBe("2026-12-01");
  });
});
