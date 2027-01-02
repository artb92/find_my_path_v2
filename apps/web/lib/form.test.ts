import type { RouteIntent } from "@find-my-path/shared";
import { describe, expect, it } from "vitest";
import { formToIntent, intentToForm } from "./form";

const intent: RouteIntent = {
  start: { type: "text", text: "Paris" },
  end: null,
  via: [
    { place: { type: "text", text: "Anneau de Longchamp" }, kind: "point", times: 3 },
    { place: { type: "text", text: "Meudon" }, kind: "area" },
  ],
  distanceKm: 60,
  elevationGainM: null,
  bike: "road",
  outAndBack: false,
  avoid: [],
  direction: null,
};

describe("route form", () => {
  it("keeps the number of laps", () => {
    expect(formToIntent(intentToForm(intent))).toEqual(intent);
  });

  it("refuses a number of laps that makes no sense", () => {
    const form = intentToForm(intent);
    form.via[0]!.times = "0";
    expect(formToIntent(form)).toMatch(/1 to 50 times/);
  });
});
