import { expect, it } from "vite-plus/test";
import { fitHandoffBrief } from "./handoffBudget.ts";

it.each([8192, 64000])("caps each brief layer before history selection at %i bytes", (budget) => {
  for (const [layer, limit] of [
    ["M3", 1500],
    ["M1", 12000],
    ["M2", 600],
  ] as const) {
    const line = layer + " " + '中"\\'.repeat(10) + "\n";
    const fitted = fitHandoffBrief(line.repeat(400), budget);
    expect(fitted).toContain(layer);
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(
      Math.min(limit, budget * (layer === "M1" ? 0.25 : 0.05)),
    );
  }
});
