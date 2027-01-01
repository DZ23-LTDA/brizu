// @vitest-environment jsdom
// Data e horário são uma tela só: um h1; o do horário é h2 e segue recebendo o foco.
import { cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useFocarTituloDaEtapa } from "@/lib/focar-titulo-da-etapa";

function Tela({ etapa }: { etapa: number }) {
  const area = useRef<HTMLDivElement>(null);
  useFocarTituloDaEtapa(area, etapa);
  return (
    <div ref={area}>
      <h1>Escolha a data</h1>
      {etapa === 3 && <h2 data-titulo-da-etapa>Escolha o horário</h2>}
    </div>
  );
}

afterEach(cleanup);

describe("título da etapa de data e horário", () => {
  it("o foco vai para o h2 marcado, não para o h1 acima dele", () => {
    const { rerender } = render(<Tela etapa={2} />);
    rerender(<Tela etapa={3} />);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2 }));
  });
});
