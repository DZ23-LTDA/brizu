import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

import {
  AVISO_LIMITE_DE_EXPORTACOES,
  csvDeClientes,
  lerClientesParaExportar,
  nomeDoArquivoDeClientes,
  type ClienteDoArquivo,
} from "@/lib/clientes/exportar-clientes";

const FUSO = "America/Sao_Paulo";
const cliente = (mudar: Partial<ClienteDoArquivo> = {}): ClienteDoArquivo => ({
  nome: "Ana",
  telefone: "11912345678",
  email: "ana@teste.invalid",
  aniversario: "1990-03-05",
  cliente_desde: "2026-01-02T01:30:00+00:00",
  aceita_ofertas: true,
  ...mudar,
});
const linhas = (c: ClienteDoArquivo[]) => csvDeClientes(c, FUSO).split("\r\n");

beforeEach(() => rpc.mockReset());

describe("arquivo de clientes", () => {
  it("leva as seis colunas, com a data no relógio da loja", () => {
    // 01:30 em UTC do dia 2 ainda é dia 1º em São Paulo
    expect(linhas([cliente()])).toEqual([
      "\uFEFFNome;Telefone;E-mail;Aniversário;Cliente desde;Aceita ofertas",
      "Ana;(11) 91234-5678;ana@teste.invalid;05/03/1990;01/01/2026;Sim",
      "",
    ]);
  });

  it("não mostra o ano que a pessoa não informou, e deixa vazio o que falta", () => {
    expect(linhas([cliente({ aniversario: "1904-02-29" })])[1]).toContain(";29/02;");
    expect(linhas([cliente({ aniversario: null, email: null, aceita_ofertas: false })])[1]).toBe(
      "Ana;(11) 91234-5678;;;01/01/2026;Não",
    );
  });

  it("nome, e-mail e telefone que viram fórmula saem como texto", () => {
    const [, linha] = linhas([
      cliente({
        nome: '=HYPERLINK("http://x";"y")',
        email: "@SUM(1)",
        telefone: "+7 999 123 4567",
      }),
    ]);
    expect(linha).toContain("'=HYPERLINK");
    expect(linha).toContain(";'@SUM(1);");
    // número de fora do padrão sai inteiro, como está na ficha
    expect(linha).toContain("'+7 999 123 4567");
  });

  it("2.500 clientes dão 2.500 linhas", () => {
    const muitos = Array.from({ length: 2500 }, (_, i) => cliente({ nome: `Cliente ${i}` }));
    expect(linhas(muitos)).toHaveLength(2502); // cabeçalho e a quebra do fim
  });

  it("o nome do arquivo leva o dia da loja", () => {
    expect(nomeDoArquivoDeClientes(FUSO, new Date("2026-12-27T01:00:00Z"))).toBe(
      "clientes-2026-12-26.csv",
    );
  });
});

describe("leitura para exportar", () => {
  it("pede o filtro e devolve a lista inteira", async () => {
    rpc.mockResolvedValue({ data: { quantidade: 1, clientes: [cliente()] }, error: null });
    await expect(lerClientesParaExportar("loja", false)).resolves.toHaveLength(1);
    expect(rpc).toHaveBeenCalledWith("brizu_exportar_clientes", {
      _shop_id: "loja",
      _so_ativos: false,
    });
  });

  it("lista menor que a quantidade registrada não vira arquivo", async () => {
    rpc.mockResolvedValue({ data: { quantidade: 2, clientes: [cliente()] }, error: null });
    await expect(lerClientesParaExportar("loja", true)).rejects.toThrow("Nada foi baixado");
  });

  it("explica o teto por hora e a falta de permissão", async () => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0001", message: "LIMITE_DE_EXPORTACOES" },
    });
    await expect(lerClientesParaExportar("loja", true)).rejects.toThrow(
      AVISO_LIMITE_DE_EXPORTACOES,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "forbidden" } });
    await expect(lerClientesParaExportar("loja", true)).rejects.toThrow("não tem permissão");
  });
});
