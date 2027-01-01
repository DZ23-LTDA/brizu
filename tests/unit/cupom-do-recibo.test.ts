/** O recibo no formato do arquivo PDF e a montagem a partir dos dados do banco (item 1.277). */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));

import { reciboDosDados } from "@/lib/financeiro/cupom";
import { cupomDoRecibo, NOTA_DA_GORJETA } from "@/lib/financeiro/recibo-da-comanda";
import { textoDoRamo } from "@/lib/loja/ramos";

const DADOS = {
  estabelecimento: "Salão",
  razao_social: null,
  cnpj: "11222333000181",
  fuso: "America/Sao_Paulo",
  comanda: {
    id: "abcdef12-0000-4000-8000-000000000000",
    closed_at: null,
    total_cents: 8000,
    discount_cents: 0,
    pago_online_cents: 0,
    payment_method: "pix",
    profissional: null,
  },
  itens: [
    { name: "Corte", quantity: 2, total_cents: 8000, unit_price_cents: 4000 },
    { name: "Barba", quantity: 1, total_cents: 0, unit_price_cents: 0 },
  ],
  devolucoes: [{ centavos: 100, forma: "cash" }],
  estornado_cents: 0,
  em_andamento_cents: 0,
};
const semEspacoFixo = (t: unknown) => JSON.stringify(t).replace(/\u00a0/g, " ");

function cupom(mudancas: Record<string, unknown> = {}, ramos: string[] = []) {
  const r = reciboDosDados({ ...DADOS, ...mudancas }, null);
  return cupomDoRecibo({
    ...r,
    fechamento: null,
    emissao: "Emitido agora",
    doRamo: textoDoRamo(ramos),
  });
}

describe("cupom do recibo", () => {
  it("preço de cada só com mais de um; devolução com sinal; sem linhas vazias", () => {
    const c = cupom();
    expect(c.dadosDoEstabelecimento).toEqual(["CNPJ: 11.222.333/0001-81"]);
    expect(c.dados).toEqual(["Comanda #abcdef12"]);
    expect(semEspacoFixo(c.itens)).toBe(
      semEspacoFixo([
        { descricao: "Corte", quantidade: 2, unitario: "R$ 40,00", total: "R$ 80,00" },
        { descricao: "Barba", quantidade: 1, total: "R$ 0,00" },
      ]),
    );
    expect(semEspacoFixo(c.totais.map((t) => `${t.rotulo}=${t.valor}`))).toContain(
      "Devolvido no local (Dinheiro)=- R$ 1,00",
    );
    expect(c.notas).toEqual([]);
  });

  it("leva o primeiro nome que o banco mandou, quem atendeu, o pacote e a nota da gorjeta", () => {
    const c = cupom({
      cliente: "Maria",
      comanda: { ...DADOS.comanda, profissional: "Ana" },
      pacote: { servico: "Barba", pacote: "Dez" },
      gorjetas: [{ nome: "Bia", centavos: 500, forma: "pix", devolvida: false }],
    });
    expect(c.dados).toEqual(["Comanda #abcdef12", "Cliente: Maria", "Atendimento com Ana"]);
    expect(c.itens[0]!.descricao).toBe("Barba, pago pelo pacote Dez");
    expect(c.notas).toEqual([NOTA_DA_GORJETA]);
  });

  it("no PDF da clínica, a linha de quem foi atendido diz paciente", () => {
    expect(cupom({ cliente: "Maria" }, ["clinica"]).dados).toContain("Paciente: Maria");
  });
});
