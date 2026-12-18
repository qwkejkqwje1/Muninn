import {
  describe,
  expect,
  it,
} from "vitest";

import {
  base64PayloadBytes,
  calculateUsage,
  serializedBytes,
  utf8Bytes,
  MiB,
} from "./storage-usage";

describe("Storage usage", () => {
  it("учитывает UTF-8", () => {
    expect(
      utf8Bytes("Привет"),
    ).toBe(12);
  });

  it("учитывает размер JSON", () => {
    expect(
      serializedBytes({
        a: 1,
      }),
    ).toBe(7);
  });

  it("пустое хранилище", () => {
    const usage = calculateUsage(
      0,
      16 * MiB,
    );

    expect(usage.percent).toBe(0);
    expect(usage.level).toBe("normal");

    expect(usage.freeBytes).toBe(
      16 * MiB,
    );
  });

  it("половина пространства", () => {
    const usage = calculateUsage(
      8 * MiB,
      16 * MiB,
    );

    expect(usage.percent).toBe(50);
    expect(usage.level).toBe("normal");
  });

  it("предупреждение после 70%", () => {
    expect(
      calculateUsage(70, 100).level,
    ).toBe("notice");
  });

  it("предупреждение после 85%", () => {
    expect(
      calculateUsage(85, 100).level,
    ).toBe("warning");
  });

  it("критическое заполнение", () => {
    expect(
      calculateUsage(95, 100).level,
    ).toBe("critical");
  });

  it("заполненное хранилище", () => {
    expect(
      calculateUsage(100, 100).level,
    ).toBe("full");
  });

  it("превышение лимита", () => {
    const usage = calculateUsage(
      120,
      100,
    );

    expect(usage.freeBytes).toBe(0);
    expect(usage.level).toBe("full");
    expect(usage.percent).toBe(120);
  });

  it("не принимает отрицательный размер", () => {
    expect(() =>
      calculateUsage(-1, 100),
    ).toThrow();
  });

  it("не принимает нулевой лимит", () => {
    expect(() =>
      calculateUsage(0, 0),
    ).toThrow();
  });

  it("считает Base64 без padding", () => {
    expect(
      base64PayloadBytes("YWJj"),
    ).toBe(3);
  });

  it("считает Base64 с padding", () => {
    expect(
      base64PayloadBytes("YQ=="),
    ).toBe(1);
  });

  it("считает Data URL", () => {
    expect(
      base64PayloadBytes(
        "data:image/png;base64,YWI=",
      ),
    ).toBe(2);
  });

  it("не принимает повреждённый Base64", () => {
    expect(() =>
      base64PayloadBytes("!bad!"),
    ).toThrow();
  });
});
