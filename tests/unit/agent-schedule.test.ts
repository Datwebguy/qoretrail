import { describe, expect, it } from "vitest";
import { expandSchedule, parseSchedule } from "../../src/agent/schedule.js";

const TO = "qor1e6r43qcymdu0mksakklylt35n8k58ns2santd2";

describe("agent schedule", () => {
  it("expands repeats in time order", () => {
    const { entries, errors } = parseSchedule({
      payments: [
        { to: TO, qor: "0.5", everySeconds: 30, times: 3 },
        { to: TO, qor: "1", times: 1 },
      ],
    });
    expect(errors).toEqual([]);
    const due = expandSchedule(entries);
    expect(due.map((d) => [d.atMs, d.bill.qor])).toEqual([
      [0, "0.5"],
      [0, "1"],
      [30_000, "0.5"],
      [60_000, "0.5"],
    ]);
  });
  it("rejects bad addresses, amounts and counts", () => {
    expect(parseSchedule({ payments: [{ to: "0xabc", qor: "1" }] }).errors.length).toBe(1);
    expect(parseSchedule({ payments: [{ to: TO, qor: "1e3" }] }).errors.length).toBe(1);
    expect(parseSchedule({ payments: [{ to: TO, qor: "1", times: 0 }] }).errors.length).toBe(1);
    expect(parseSchedule({ payments: [] }).errors.length).toBe(1);
    expect(parseSchedule(null).errors.length).toBe(1);
  });
});
