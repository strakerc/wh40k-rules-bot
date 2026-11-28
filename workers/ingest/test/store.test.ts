import { describe, expect, it } from "vitest";
import { positiveInt } from "../src/index";

describe("positiveInt", () => {
  it("accepts positive integers and falls back otherwise", () => {
    expect(positiveInt("5", 20)).toBe(5);
    expect(positiveInt("0", 20)).toBe(20);
    expect(positiveInt("-1", 20)).toBe(20);
    expect(positiveInt("abc", 20)).toBe(20);
    expect(positiveInt(undefined, 20)).toBe(20);
  });
});
