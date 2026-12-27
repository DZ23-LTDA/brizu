import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * F27-8: o cliente liga e desliga, por loja, o consentimento de marketing em
 * /app/perfil. A regra (só a própria conta, equipe não aceita, histórico) é do
 * banco (supabase/verificacoes/consentimento-do-cliente.sql); aqui, a tela.
 */
type Loja = {
  shop_id: string;
  loja: string;
  aceito: boolean;
  atualizado_em: string | null;
  texto: string;
  versao: string;
  impedimento: string | null;
};

const banco = vi.hoisted(() => ({
  lojas: [] as unknown[],
  falhaNaLeitura: false,
  erroAoGravar: null as string | null,
  gravacoes: [] as unknown[],
}));
const avisos = vi.hoisted(() => ({ ok: [] as string[], erro: [] as string[] }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (nome: string, args?: { _shop_id: string; _aceito: boolean }) => {
      if (nome === "brizu_meus_consentimentos") {
        return banco.falhaNaLeitura
          ? { data: null, error: new Error("fora do ar") }
          : { data: structuredClone(banco.lojas), error: null };
      }
      banco.gravacoes.push(args);
      if (banco.erroAoGravar) return { error: new Error(banco.erroAoGravar) };
      for (const l of banco.lojas as Loja[])
        if (l.shop_id === args!._shop_id) l.aceito = args!._aceito;
      return { error: null };
    },
  },
}));
vi.mock("sonner", () => ({
  toast: {
    success: (m: string) => avisos.ok.push(m),
    error: (m: string) => avisos.erro.push(m),
  },
}));

const { CartaoAvisosEOfertas } = await import("@/components/conta/cartao-avisos-e-ofertas");

const loja = (extra: Partial<Loja> = {}): Loja => ({
  shop_id: "s1",
  loja: "Barbearia Azul",
  aceito: false,
  atualizado_em: null,
  texto: "Quero receber ofertas de Barbearia Azul pelo WhatsApp.",
  versao: "1",
  impedimento: null,
  ...extra,
});
const chave = () => screen.findByRole("switch", { name: /ofertas de Barbearia Azul/ });

beforeEach(() => {
  banco.lojas = [loja()];
  banco.falhaNaLeitura = false;
  banco.erroAoGravar = null;
  banco.gravacoes = [];
  avisos.ok = [];
  avisos.erro = [];
});
afterEach(cleanup);

describe("Avisos e ofertas no perfil (F27-8)", () => {
  it("começa desligado; ligar grava a loja e a versão do texto lido", async () => {
    render(<CartaoAvisosEOfertas />);
    const s = await chave();
    expect(s).toHaveAttribute("aria-checked", "false");
    fireEvent.click(s);
    await waitFor(() => expect(s).toHaveAttribute("aria-checked", "true"));
    expect(banco.gravacoes).toEqual([{ _shop_id: "s1", _aceito: true, _versao: "1" }]);
    expect(avisos.ok).toEqual(["Pronto: Barbearia Azul pode mandar ofertas."]);
  });

  it("desligar grava a recusa", async () => {
    banco.lojas = [loja({ aceito: true, atualizado_em: "2026-12-10T12:00:00Z" })];
    render(<CartaoAvisosEOfertas />);
    const s = await chave();
    expect(screen.getByText(/Ligado desde 10\/12/)).toBeInTheDocument();
    fireEvent.click(s);
    await waitFor(() => expect(s).toHaveAttribute("aria-checked", "false"));
    expect(banco.gravacoes).toEqual([{ _shop_id: "s1", _aceito: false, _versao: "1" }]);
  });

  it("falha ao gravar: avisa e continua mostrando o que está gravado", async () => {
    banco.erroAoGravar = "fora do ar";
    render(<CartaoAvisosEOfertas />);
    const s = await chave();
    fireEvent.click(s);
    await waitFor(() => expect(avisos.erro).toHaveLength(1));
    await waitFor(() => expect(s).toBeEnabled());
    expect(s).toHaveAttribute("aria-checked", "false");
    expect(avisos.ok).toEqual([]);
  });

  it("texto mudou no banco: pede para ler de novo", async () => {
    banco.erroAoGravar = "texto_desatualizado";
    render(<CartaoAvisosEOfertas />);
    fireEvent.click(await chave());
    await waitFor(() =>
      expect(avisos.erro).toEqual(["O texto mudou. Leia de novo e ligue se concordar."]),
    );
  });

  it("falha ao ler: sem controle, com botão de tentar de novo", async () => {
    banco.falhaNaLeitura = true;
    render(<CartaoAvisosEOfertas />);
    const de_novo = await screen.findByRole("button", { name: /tentar carregar suas escolhas/i });
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    banco.falhaNaLeitura = false;
    fireEvent.click(de_novo);
    expect(await chave()).toBeInTheDocument();
  });

  it("conta sem cadastro em loja", async () => {
    banco.lojas = [];
    render(<CartaoAvisosEOfertas />);
    expect(
      await screen.findByText(/ainda não tem cadastro em nenhum estabelecimento/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("telefone não confirmado: explica e não oferece o controle", async () => {
    banco.lojas = [loja({ impedimento: "telefone_nao_confirmado" })];
    render(<CartaoAvisosEOfertas />);
    expect(await screen.findByText(/precisa estar confirmado na sua conta/)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("equipe da loja: não oferece o aceite, mas deixa desligar o que está ligado", async () => {
    banco.lojas = [loja({ impedimento: "equipe" })];
    const { unmount } = render(<CartaoAvisosEOfertas />);
    expect(await screen.findByText(/faz parte da equipe/)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    unmount();
    banco.lojas = [loja({ impedimento: "equipe", aceito: true })];
    render(<CartaoAvisosEOfertas />);
    expect(await chave()).toBeEnabled();
  });
});
