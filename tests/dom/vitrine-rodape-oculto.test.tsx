import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { VitrineRodape } from "@/components/vitrine/vitrine-isolada";

describe("rodapé do agendamento", () => {
  it("por padrão aparece, com os links legais", () => {
    render(<VitrineRodape />);
    const rodape = screen.getByRole("contentinfo");
    expect(rodape.className).not.toContain("invisible");
    expect(screen.getByRole("link", { name: "Termos de uso" })).toBeVisible();
  });

  it("oculto aplica a classe invisible (visibility hidden: guarda o lugar, sai de cena e do foco)", () => {
    render(<VitrineRodape oculto />);
    // a classe invisible é visibility:hidden: mantém a altura, não conta no deslocamento
    expect(document.querySelector("footer")?.className).toContain("invisible");
  });
});
