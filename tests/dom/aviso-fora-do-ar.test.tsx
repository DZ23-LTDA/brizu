import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// R64: suspenso ou oculto pela plataforma. A dona lê o motivo e fala com o suporte; a equipe fala com a dona.
const m = vi.hoisted(() => ({ resposta: { data: [] as unknown, error: null as unknown } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(async () => m.resposta) },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { AvisoForaDoAr } = await import("@/components/aviso-fora-do-ar");
const situacao = (parcial: Record<string, unknown>) => {
  m.resposta = {
    data: [
      {
        suspensa: false,
        oculta: false,
        motivo_da_suspensao: null,
        motivo_da_ocultacao: null,
        ...parcial,
      },
    ],
    error: null,
  };
};
const abrir = (falaComOSuporte: boolean) =>
  render(
    <AvisoForaDoAr shopId="loja-a" falaComOSuporte={falaComOSuporte}>
      <p>Escolha um plano</p>
    </AvisoForaDoAr>,
  );

afterEach(cleanup);

describe("aviso de fora do ar", () => {
  it("suspenso, para a dona: motivo e suporte, no lugar do aviso do plano", async () => {
    situacao({ suspensa: true, motivo_da_suspensao: "denúncia em análise" });
    abrir(true);
    expect(await screen.findByText(/está suspenso pelo Brizu/)).toBeTruthy();
    expect(screen.getByText("Motivo: denúncia em análise")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Falar com o suporte" }).getAttribute("href")).toMatch(
      /^https:\/\/wa\.me\//,
    );
    expect(screen.queryByText("Escolha um plano")).toBeNull();
  });

  it("suspenso, para a recepção: sem motivo e sem suporte, fala com a dona", async () => {
    situacao({ suspensa: true });
    abrir(false);
    expect(await screen.findByText("Fale com a dona do estabelecimento.")).toBeTruthy();
    expect(screen.queryByText(/Motivo/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("oculto: avisa e mantém o aviso do plano", async () => {
    situacao({ oculta: true, motivo_da_ocultacao: "fotos de terceiros" });
    abrir(true);
    expect(await screen.findByText(/está oculto da vitrine pelo Brizu/)).toBeTruthy();
    expect(screen.getByText("Motivo: fotos de terceiros")).toBeTruthy();
    expect(screen.getByText("Escolha um plano")).toBeTruthy();
  });

  it("no ar, ou sem resposta do servidor: só o aviso do plano", async () => {
    for (const resposta of [
      { data: [], error: null },
      { data: null, error: { message: "função ausente" } },
    ]) {
      m.resposta = resposta;
      abrir(true);
      await waitFor(() => expect(screen.getByText("Escolha um plano")).toBeTruthy());
      expect(screen.queryByRole("status")).toBeNull();
      cleanup();
    }
  });
});
