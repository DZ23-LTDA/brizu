import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { PublicLayout } from "@/components/public/public-layout";
import { formatOpeningDay, sortOpeningHours } from "@/lib/agenda/expediente/opening-hours";

vi.mock("@/components/public/public-header", () => ({ PublicHeader: () => null }));
vi.mock("@/components/public/public-footer", () => ({ PublicFooter: () => null }));

describe("public page regressions", () => {
  it("reserves vertical space for the fixed public header", () => {
    const markup = renderToStaticMarkup(
      createElement(PublicLayout, {
        title: "Título público",
        children: createElement("p", null, "Conteúdo"),
      }),
    );

    expect(markup).toContain('<main class="flex-1 pt-32 sm:pt-36">');
  });

  it.each([
    ["Mon", "Segunda-feira"],
    ["tuesday", "Terça-feira"],
    ["Wed", "Quarta-feira"],
    ["quinta_feira", "Quinta-feira"],
    ["Fri", "Sexta-feira"],
    ["sábado", "Sábado"],
    ["Sun", "Domingo"],
  ])("localizes %s as %s", (input, expected) => {
    expect(formatOpeningDay(input)).toBe(expected);
  });

  it("orders persisted opening hours from Monday through Sunday", () => {
    const hours = sortOpeningHours({ Fri: "09:00", Mon: "09:00", Sun: "Fechado", Wed: "09:00" });
    expect(hours.map(([day]) => day)).toEqual(["Mon", "Wed", "Fri", "Sun"]);
  });
});
