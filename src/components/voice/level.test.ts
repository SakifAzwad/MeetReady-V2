import { describe, expect, it } from "vitest";
import { rms, SILENT_RMS } from "./level";

describe("rms", () => {
  it("is 0 for silence and for no samples", () => {
    expect(rms(new Float32Array(1024))).toBe(0);
    expect(rms(new Float32Array(0))).toBe(0);
  });

  it("puts a quiet voice above the silence line and room hiss below it", () => {
    const tone = (amplitude: number) =>
      Float32Array.from({ length: 1024 }, (_, i) => amplitude * Math.sin((2 * Math.PI * 220 * i) / 48_000));
    expect(rms(tone(1))).toBeCloseTo(Math.SQRT1_2, 2);
    expect(rms(tone(0.05))).toBeGreaterThan(SILENT_RMS); // a quiet voice
    expect(rms(tone(0.005))).toBeLessThan(SILENT_RMS); // hiss after noise suppression
  });
});
