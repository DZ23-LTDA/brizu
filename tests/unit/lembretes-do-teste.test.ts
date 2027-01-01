/**
 * R64 (20261124003399): fim do teste grátis. Roda enviarLembretesDoTeste com o banco simulado: cada aviso sai uma vez, no
 * dia e na hora do estabelecimento, e quem assinou não recebe nada.
 */
import { textoDoRamo } from "@/lib/loja/ramos";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  email: vi.fn(),
  push: vi.fn(),
  plano: {} as Record<string, unknown>,
  aoLerPlano: null as null | (() => void),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: (...a: unknown[]) => estado.email(...a),
}));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: (...a: unknown[]) => estado.push(...a),
}));

import {
  avisoDoTeste,
  enviarLembretesDoTeste,
  textoDoTeste,
} from "@/lib/financeiro/billing/lembretes-do-teste.server";

const SP = "America/Sao_Paulo";
/** 09:00 em Brasília, a primeira rodada do dia. */
const NOVE = new Date("2026-12-10T12:00:00Z");
const FIM = "2026-12-13T18:00:00.000Z"; // 13/12 às 15:00 em Brasília

type Linha = Record<string, unknown>;

function montar(loja: Linha = {}) {
  const dados = {
    id: "loja-1",
    name: "Studio X",
    owner_id: "dona-1",
    timezone: SP,
    trial_ends_at: FIM,
    ...loja,
  };
  estado.plano = { tier: "free", status: "active", trial_ends_at: dados.trial_ends_at };
  const sb = makeSupabaseMock(
    { shops: [dados], brizu_lembretes_cobranca: [] },
    {
      gravar: true,
      unicas: { brizu_lembretes_cobranca: ["shop_id", "tipo", "vencimento"] },
      padroes: { brizu_lembretes_cobranca: { entregue: false } },
    },
  );
  estado.sb = Object.assign(sb, {
    auth: {
      admin: { getUserById: async () => ({ data: { user: { email: "dona@exemplo.test" } } }) },
    },
    rpc: async (nome: string) => {
      expect(nome).toBe("dz23_plan_state");
      estado.aoLerPlano?.();
      return { data: [estado.plano], error: null };
    },
  }) as never;
}
const reservas = () => estado.sb!.tabelas.brizu_lembretes_cobranca as Linha[];
const assuntos = () => estado.email.mock.calls.map((c) => (c[0] as { subject: string }).subject);
const rodar = (quando: string | Date) => {
  vi.setSystemTime(new Date(quando));
  return enviarLembretesDoTeste(new Date(quando));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOVE);
  estado.aoLerPlano = null;
  estado.email.mockReset().mockResolvedValue({ ok: true });
  estado.push.mockReset().mockResolvedValue({ sent: 0 });
});
afterEach(() => vi.useRealTimers());

describe("fim do teste: um aviso de cada", () => {
  it("3 dias antes, na véspera e no dia; duas rodadas por dia não repetem", async () => {
    montar();
    for (const dia of ["09", "10", "11", "12", "13", "14", "15"]) {
      await rodar(`2026-12-${dia}T12:00:00Z`);
      await rodar(`2026-12-${dia}T13:00:00Z`);
    }
    expect(assuntos()).toEqual([
      "Seu teste do Brizu termina em 3 dias",
      "Seu teste do Brizu termina amanhã",
      "Seu teste do Brizu termina hoje",
    ]);
    expect(reservas().every((r) => r.entregue)).toBe(true);
  });

  it("duas rodadas ao mesmo tempo: um e-mail", async () => {
    montar();
    await Promise.all([enviarLembretesDoTeste(NOVE), enviarLembretesDoTeste(NOVE)]);
    expect(estado.email).toHaveBeenCalledTimes(1);
  });

  it("quem assinou entre a reserva e o envio não recebe nada, e a reserva sai", async () => {
    montar();
    estado.aoLerPlano = () => {
      expect(reservas()).toHaveLength(1);
      estado.plano = { ...estado.plano, tier: "pro" };
    };
    expect(await enviarLembretesDoTeste(NOVE)).toMatchObject({ enviados: 0, falhas: 0 });
    expect(estado.email).not.toHaveBeenCalled();
    expect(estado.push).not.toHaveBeenCalled();
    expect(reservas()).toEqual([]);
  });

  it.each([
    ["plano concedido", { tier: "pro" }],
    ["cancelado ou suspenso", { status: "canceled" }],
  ])("%s: nada", async (_nome, plano) => {
    montar();
    Object.assign(estado.plano, plano);
    await enviarLembretesDoTeste(NOVE);
    expect(estado.email).not.toHaveBeenCalled();
  });

  it("teste prorrogado: os avisos recomeçam com a data nova", async () => {
    montar();
    await rodar(NOVE);
    const novo = "2026-12-20T18:00:00.000Z";
    (estado.sb!.tabelas.shops as Linha[])[0]!.trial_ends_at = novo;
    estado.plano.trial_ends_at = novo;
    await rodar("2026-12-12T12:00:00Z");
    expect(estado.email).toHaveBeenCalledTimes(1);
    await rodar("2026-12-17T12:00:00Z");
    expect(assuntos()).toEqual(Array(2).fill("Seu teste do Brizu termina em 3 dias"));
  });

  it("nenhum canal entregou: não vira enviado, e a rodada seguinte tenta de novo", async () => {
    montar();
    estado.email.mockResolvedValueOnce({ ok: false });
    expect(await rodar(NOVE)).toMatchObject({ enviados: 0, semCanal: 1 });
    expect(reservas()).toEqual([]);
    expect(await rodar("2026-12-10T13:00:00Z")).toMatchObject({ enviados: 1 });
  });

  it("o e-mail falha e o push funcionaria: nada sai agora, e os dois saem na rodada seguinte", async () => {
    montar();
    estado.push.mockResolvedValue({ sent: 1 });
    estado.email.mockResolvedValueOnce({ ok: false });
    expect(await rodar(NOVE)).toMatchObject({ enviados: 0, semCanal: 1 });
    expect(estado.push).not.toHaveBeenCalled();
    await rodar("2026-12-10T13:00:00Z");
    expect(reservas()).toMatchObject([{ entregue: true, canais: ["email", "push"] }]);
  });

  it("sem conseguir ler o e-mail da conta, o push também espera", async () => {
    montar();
    estado.push.mockResolvedValue({ sent: 1 });
    const admin = (estado.sb as unknown as { auth: { admin: { getUserById: unknown } } }).auth
      .admin;
    admin.getUserById = async () => ({ data: { user: null }, error: { message: "fora" } });
    expect(await rodar(NOVE)).toMatchObject({ enviados: 0, semCanal: 1 });
    expect(estado.push).not.toHaveBeenCalled();
    expect(reservas()).toEqual([]);
  });

  it("erro ao montar o aviso de um não para os outros, e a reserva é solta", async () => {
    // um nome que não vira texto
    montar({ name: { toString: null, valueOf: null } });
    const lojas = estado.sb!.tabelas.shops as Linha[];
    lojas.push({ ...lojas[0]!, id: "loja-2", name: "Outro" });
    expect(await rodar(NOVE)).toMatchObject({ enviados: 1, falhas: 1 });
    expect(reservas()).toMatchObject([{ shop_id: "loja-2", entregue: true }]);
  });

  it("a consulta do plano de um quebra: os outros recebem, e a reserva é solta", async () => {
    montar();
    const lojas = estado.sb!.tabelas.shops as Linha[];
    lojas.push({ ...lojas[0]!, id: "loja-2" });
    estado.aoLerPlano = () => {
      estado.aoLerPlano = null;
      throw new Error("rede");
    };
    expect(await rodar(NOVE)).toMatchObject({ enviados: 1, falhas: 1 });
    expect(reservas()).toMatchObject([{ shop_id: "loja-2", entregue: true }]);
  });

  it("o push leva à tela da assinatura, nunca aos planos", async () => {
    montar();
    await enviarLembretesDoTeste(NOVE);
    expect(estado.push).toHaveBeenCalledWith("dona-1", {
      title: "Seu teste do Brizu termina em 3 dias",
      body: "Veja o que muda e o que continua funcionando.",
      url: "/escolher-contexto?loja=loja-1&tela=assinaturas",
    });
  });
});

describe("o aviso do meio do teste (30 dias)", () => {
  // fim em 13/12: o meio é 15 dias antes (28/11); 29/11 só cobre a rodada perdida
  const fim = new Date(FIM);
  const em = (dia: string) => avisoDoTeste(fim, new Date(`2026-11-${dia}T12:00:00Z`), SP);

  it("sai 15 dias antes, com um dia de folga, e nunca fora dessa janela", () => {
    expect(em("27")).toBeNull();
    expect(em("28")).toBe("teste_na_metade");
    expect(em("29")).toBe("teste_na_metade");
    expect(em("30")).toBeNull();
  });

  it("um só e-mail por fim de teste, mesmo com várias rodadas, e o banco entrega a loja à rotina", async () => {
    montar();
    for (const dia of ["27", "28", "29", "30"]) {
      await rodar(`2026-11-${dia}T12:00:00Z`);
      await rodar(`2026-11-${dia}T13:00:00Z`);
    }
    expect(assuntos()).toEqual(["Faltam 15 dias do seu teste do Brizu"]);
    expect(reservas()).toMatchObject([{ tipo: "teste_na_metade", entregue: true }]);
  });

  it("convida a usar o sistema: abre o painel, sem planos, desconto nem urgência", async () => {
    montar();
    estado.push.mockResolvedValue({ sent: 1 });
    await rodar("2026-11-28T12:00:00Z");
    const envio = estado.email.mock.calls[0]![0] as { html: string; text: string };
    for (const corpo of [envio.html, envio.text]) {
      expect(corpo).toContain("Abrir o painel");
      // o painel abre pelo estabelecimento do aviso, nunca direto em /admin
      expect(corpo).toContain("/escolher-contexto?loja=loja-1");
      expect(corpo).toContain("tela=hoje");
      expect(corpo).not.toContain("/admin");
      expect(corpo).not.toMatch(/Escolher um plano|\/planos|R\$|desconto|última chance/);
    }
    expect(envio.text).toContain("tudo continua liberado");
    expect(envio.html).toContain("&amp;tela=hoje");
    expect(estado.push.mock.calls[0]![1]).toMatchObject({
      body: "Todos os recursos seguem liberados até o fim do teste.",
      url: "/escolher-contexto?loja=loja-1&tela=hoje",
    });
  });

  it("teste encurtado (3 dias) ou de 7 dias antigo nunca chega ao meio", () => {
    for (const restam of [3, 2, 1, 0, 7, 6, 5, 4]) {
      const agora = new Date("2026-12-01T12:00:00Z");
      const curto = new Date(agora.getTime() + restam * 86_400_000);
      expect(avisoDoTeste(curto, agora, SP)).not.toBe("teste_na_metade");
    }
  });

  it("quem assinou antes do meio não recebe", async () => {
    montar();
    estado.plano.tier = "pro";
    await rodar("2026-11-28T12:00:00Z");
    expect(estado.email).not.toHaveBeenCalled();
    expect(reservas()).toEqual([]);
  });
});

describe("o dia e a hora são os do estabelecimento", () => {
  it("no Acre a rodada das 9h de Brasília é cedo demais; a das 10h vale", () => {
    const fim = new Date(FIM);
    expect(avisoDoTeste(fim, NOVE, "America/Rio_Branco")).toBeNull();
    expect(avisoDoTeste(fim, new Date("2026-12-10T13:00:00Z"), "America/Rio_Branco")).toBe(
      "teste_em_3_dias",
    );
  });

  it("nunca antes das 8h nem a partir das 20h", () => {
    const fim = new Date(FIM);
    expect(avisoDoTeste(fim, new Date("2026-12-10T10:59:00Z"), SP)).toBeNull();
    expect(avisoDoTeste(fim, new Date("2026-12-10T11:00:00Z"), SP)).toBe("teste_em_3_dias");
    expect(avisoDoTeste(fim, new Date("2026-12-10T23:00:00Z"), SP)).toBeNull();
  });

  it("o fim às 23h30 é daquele dia, não do seguinte", () => {
    const fim = new Date("2026-12-14T02:30:00Z"); // 13/12 às 23:30 em Brasília
    expect(avisoDoTeste(fim, new Date("2026-12-12T12:00:00Z"), SP)).toBe("teste_em_1_dia");
  });

  it("rodada perdida: o dia seguinte manda com o número de dias certo", () => {
    const fim = new Date(FIM);
    const dia11 = new Date("2026-12-11T12:00:00Z");
    expect(avisoDoTeste(fim, dia11, SP)).toBe("teste_em_3_dias");
    expect(textoDoTeste("teste_em_3_dias", fim, dia11, SP, null, textoDoRamo(null)).assunto).toBe(
      "Seu teste do Brizu termina em 2 dias",
    );
    const dia14 = new Date("2026-12-14T12:00:00Z");
    expect(textoDoTeste("teste_terminou", fim, dia14, SP, null, textoDoRamo(null)).assunto).toBe(
      "Seu teste do Brizu terminou ontem",
    );
    expect(avisoDoTeste(fim, new Date("2026-12-15T12:00:00Z"), SP)).toBeNull();
  });
});

describe("texto", () => {
  const fim = new Date(FIM);
  const tudo = (tipo: Parameters<typeof textoDoTeste>[0], quando: string) => {
    const t = textoDoTeste(tipo, fim, new Date(quando), SP, "Studio X", textoDoRamo(null));
    return [t.assunto, ...t.paragrafos].join("\n");
  };

  it("3 dias antes diz o que muda, o que fica e os planos", () => {
    const t = tudo("teste_em_3_dias", "2026-12-10T12:00:00Z");
    expect(t).toMatch(/13\/12\/2026, às 15:00/);
    expect(t).toMatch(/O que muda:/);
    expect(t).toMatch(/O que fica:/);
    expect(t).toMatch(/Planos: .+R\$/);
  });

  it("sem desconto, urgência nem travessão, em nenhum", () => {
    for (const [tipo, quando] of [
      ["teste_na_metade", "2026-11-28T12:00:00Z"],
      ["teste_em_3_dias", "2026-12-10T12:00:00Z"],
      ["teste_em_1_dia", "2026-12-12T12:00:00Z"],
      ["teste_terminou", "2026-12-13T12:00:00Z"],
    ] as const)
      expect(tudo(tipo, quando)).not.toMatch(
        /desconto|última chance|corra|agora mesmo|só hoje|—|!/i,
      );
  });

  it("o e-mail traz o botão para escolher um plano, também em texto puro", async () => {
    montar();
    await enviarLembretesDoTeste(NOVE);
    const envio = estado.email.mock.calls[0]![0] as { html: string; text: string };
    for (const corpo of [envio.html, envio.text]) {
      expect(corpo).toContain("Escolher um plano");
      expect(corpo).toContain("/planos");
    }
  });
});

const PESSOAS_DO_RAMO = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

it.each(PESSOAS_DO_RAMO)("o e-mail usa a palavra do ramo (%s)", (ramo, pessoa) => {
  const agora = new Date("2026-12-12T12:00:00Z");
  const t = textoDoTeste("teste_em_1_dia", new Date(FIM), agora, SP, null, textoDoRamo([ramo]));
  expect(t.paragrafos.join(" ")).toContain(`seus ${pessoa}s deixam de agendar online`);
});
