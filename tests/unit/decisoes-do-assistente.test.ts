import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  dataEmDiaFechado,
  decidirPedidoDeConfirmacao,
  etapaSemData,
} from "@/components/booking-wizard/decisoes-do-assistente";

const slot30 = {
  start: new Date("2026-12-20T13:00:00Z"),
  end: new Date("2026-12-20T13:30:00Z"),
};

describe("R21 (a): pedido de voltar à confirmação feito pelo login", () => {
  it("escolha montada e duração igual à do serviço: atende", () => {
    expect(
      decidirPedidoDeConfirmacao({
        carregandoLoja: false,
        slot: slot30,
        temProfissional: true,
        duracaoDoServicoMin: 30,
      }),
    ).toBe("atender");
  });

  it("login ANTES de a loja carregar: o pedido fica guardado (antes caía)", () => {
    expect(
      decidirPedidoDeConfirmacao({
        carregandoLoja: true,
        slot: null,
        temProfissional: false,
        duracaoDoServicoMin: null,
      }),
    ).toBe("manter");
  });

  it("carregando com uma escolha já montada (nova tentativa): ainda espera", () => {
    expect(
      decidirPedidoDeConfirmacao({
        carregandoLoja: true,
        slot: slot30,
        temProfissional: true,
        duracaoDoServicoMin: 30,
      }),
    ).toBe("manter");
  });

  it("loja carregada e escolha incompleta: descarta (troca futura não abre a confirmação)", () => {
    expect(
      decidirPedidoDeConfirmacao({
        carregandoLoja: false,
        slot: null,
        temProfissional: true,
        duracaoDoServicoMin: 30,
      }),
    ).toBe("descartar");
    expect(
      decidirPedidoDeConfirmacao({
        carregandoLoja: false,
        slot: slot30,
        temProfissional: false,
        duracaoDoServicoMin: 30,
      }),
    ).toBe("descartar");
  });

  it("duração do horário diferente da do serviço hoje: não atende", () => {
    expect(
      decidirPedidoDeConfirmacao({
        carregandoLoja: false,
        slot: slot30,
        temProfissional: true,
        duracaoDoServicoMin: 45,
      }),
    ).toBe("descartar");
    expect(
      decidirPedidoDeConfirmacao({
        carregandoLoja: true,
        slot: slot30,
        temProfissional: true,
        duracaoDoServicoMin: 45,
      }),
    ).toBe("manter");
  });
});

describe("R21 (b): dias fechados que chegam depois da restauração", () => {
  // 2026-12-20 é domingo (0)
  const domingo = new Date(2026, 11, 20, 12);

  it("a data restaurada cai num dia que passou a estar fechado", () => {
    expect(dataEmDiaFechado(domingo, [])).toBe(false);
    expect(dataEmDiaFechado(domingo, [0])).toBe(true);
    expect(dataEmDiaFechado(null, [0])).toBe(false);
  });

  it("a etapa volta à 3 (data e horário), nunca avança", () => {
    expect(etapaSemData(6)).toBe(3);
    expect(etapaSemData(5)).toBe(3);
    expect(etapaSemData(3)).toBe(3);
    expect(etapaSemData(2)).toBe(2);
  });
});

describe("R21: ligação na rota", () => {
  const pagina = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");

  it("o pedido usa o estado da carga da loja e só é limpo quando não é para manter", () => {
    expect(pagina).toMatch(/carregandoLoja: shopLoading,/);
    expect(pagina).toMatch(/if \(decisao === "manter"\) return;\s*setPedeConfirmacao\(false\);/);
    expect(pagina).toMatch(/\[pedeConfirmacao, shopLoading, slot, professional, service\]/);
  });

  it("a restauração monta a escolha e encerra a carga sem await no meio (um só commit)", () => {
    const inicio = pagina.indexOf("setService(draftService);");
    const fim = pagina.indexOf("setShopLoading(false);", pagina.indexOf("setSlot(slotDoRascunho)"));
    expect(inicio).toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(inicio);
    expect(pagina.slice(inicio, fim)).not.toMatch(/\bawait\b|\.then\(|setTimeout/);
  });

  it("os dias fechados novos rebaixam a etapa pela mesma regra", () => {
    expect(pagina).toMatch(/if \(!dataEmDiaFechado\(date, diasFechados, datasAbertas\)\) return;/);
    expect(pagina).toMatch(/setStep\(\(atual\) => etapaSemData\(atual\)\);/);
  });
});

describe("domingo aberto por horário especial", () => {
  it("só a data com horário especial deixa de contar como fechada", () => {
    expect(dataEmDiaFechado(new Date(2026, 11, 27), [0], ["2026-12-27"])).toBe(false);
    expect(dataEmDiaFechado(new Date(2027, 0, 3), [0], ["2026-12-27"])).toBe(true);
  });
});
