import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OQueContinua } from "@/components/admin/o-que-continua";
import type { ForaDoAr } from "@/lib/loja/fora-do-ar";

const m = vi.hoisted(() => ({ situacao: null as unknown }));
vi.mock("@/lib/loja/fora-do-ar", () => ({ useForaDoAr: () => m.situacao }));

afterEach(cleanup);

describe("o que continua funcionando sem um plano", () => {
  it("plano vencido: lista o que ainda dá para fazer, no destino do botão do aviso", () => {
    m.situacao = null;
    const { container } = render(<OQueContinua shopId="loja-1" emTeste={false} />);
    expect(container.querySelector("#o-que-continua")).not.toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });

  it("com o teste valendo, fala do que vem depois", () => {
    m.situacao = null;
    render(<OQueContinua shopId="loja-1" emTeste />);
    expect(screen.getByText("O que continua funcionando quando o teste acabar")).toBeTruthy();
  });

  it("suspenso ou ainda sem resposta: não promete nada", () => {
    const suspenso: ForaDoAr = {
      suspensa: true,
      oculta: false,
      motivo_da_suspensao: null,
      motivo_da_ocultacao: null,
    };
    for (m.situacao of [suspenso, undefined]) {
      const { container } = render(<OQueContinua shopId="loja-1" emTeste={false} />);
      expect(container.textContent).toBe("");
      cleanup();
    }
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

it.each(PESSOAS)("a lista usa a palavra do ramo (%s)", (ramo, pessoa) => {
  m.situacao = null;
  render(
    <RamosDaTelaProvider value={[ramo]}>
      <OQueContinua shopId="loja-1" emTeste={false} />
    </RamosDaTelaProvider>,
  );
  expect(screen.getByText(`Devolver valores aos ${pessoa}s e movimentar o caixa`)).toBeTruthy();
});
