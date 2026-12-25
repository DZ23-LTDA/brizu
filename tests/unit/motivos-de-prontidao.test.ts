import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { MOTIVOS, fimDaCarencia, itensDeProntidao } from "@/lib/loja/motivos-de-prontidao";

const estado = (access: string) => ({ tier: "pro", access });
const PLANO = ["plan_not_active", "plan_no_online_booking"];

const FUSO = "America/Sao_Paulo";

describe("itensDeProntidao: motivos de plano pelo estado de acesso", () => {
  it("na carência os dois motivos de plano viram UMA linha, com o texto da carência", () => {
    const itens = itensDeProntidao(PLANO, estado("GRACE"), FUSO);
    expect(itens).toHaveLength(1);
    expect(itens[0]!.texto).toContain("Pagamento pendente");
    expect(itens[0]!.texto).toContain("agendamento online está pausado");
    expect(itens[0]!.texto).toContain("a agenda no painel continua");
    expect(itens[0]!.texto).toContain("a conta passa a perfil Vitrine (sem agenda)");
    expect(itens[0]!.ehDePlano).toBe(true);
    expect(itens[0]!.para).toBe("/admin/assinaturas");
  });

  it("só o motivo do agendamento online (carência 'ainda active') também vira a linha da carência", () => {
    const itens = itensDeProntidao(["plan_no_online_booking"], estado("GRACE"), FUSO);
    expect(itens.map((i) => i.texto)).toEqual([expect.stringContaining("Pagamento pendente")]);
  });

  it("no modo de leitura a linha diz 'Modo de leitura' e perfil Vitrine, sem prometer data ou valor", () => {
    const itens = itensDeProntidao(PLANO, estado("RESTRICTED"), FUSO);
    expect(itens).toHaveLength(1);
    expect(itens[0]!.texto).toBe("Modo de leitura: a conta está em perfil Vitrine (sem agenda).");
    expect(itens[0]!.texto).not.toMatch(/\d|R\$|reembols|cancel/i);
  });

  it("teste, plano em dia, estado desconhecido ou sem leitura: cada motivo mantém o texto, sem palpite", () => {
    for (const e of [estado("TRIAL"), estado("FULL"), estado("OUTRO"), null, undefined]) {
      const itens = itensDeProntidao(PLANO, e, FUSO);
      expect(itens.map((i) => i.texto)).toEqual([
        "O plano da conta não está ativo",
        "O plano da conta não libera o agendamento online",
      ]);
    }
  });

  it("o motivo plan_no_online_booking nunca aparece como código cru", () => {
    for (const e of [estado("TRIAL"), estado("GRACE"), estado("RESTRICTED"), null]) {
      const textos = itensDeProntidao(["plan_no_online_booking"], e, FUSO).map((i) => i.texto);
      expect(textos.join(" ")).not.toContain("plan_no_online_booking");
    }
    expect(MOTIVOS.plan_no_online_booking?.texto).toBe(
      "O plano da conta não libera o agendamento online",
    );
  });

  it("motivos que não são de plano não mudam com o estado, e só os de plano levam a marca ehDePlano", () => {
    const itens = itensDeProntidao(
      ["no_location", "plan_not_active", "bookings_disabled"],
      estado("GRACE"),
      FUSO,
    );
    expect(itens.map((i) => [i.ehDePlano, i.para])).toEqual([
      [false, "/admin/configuracoes"],
      [true, "/admin/assinaturas"],
      [false, "/admin/configuracoes"],
    ]);
    expect(itens[0]!.texto).toBe("Endereço ou cidade não informados");
  });

  it("a linha de plano ocupa o lugar do primeiro motivo de plano (a ordem dos demais não muda)", () => {
    const itens = itensDeProntidao(
      ["no_location", "plan_not_active", "bookings_disabled", "plan_no_online_booking"],
      estado("RESTRICTED"),
      FUSO,
    );
    expect(itens.map((i) => i.ehDePlano)).toEqual([false, true, false]);
  });

  it("motivo desconhecido aparece com o próprio código, nunca some", () => {
    const itens = itensDeProntidao(["motivo_novo"], estado("FULL"), FUSO);
    expect(itens).toEqual([
      { texto: "motivo_novo", para: "/admin", acao: "Abrir", ehDePlano: false },
    ]);
  });
});

describe("fimDaCarencia e a carência com data", () => {
  it("é o vencimento mais 3 dias, no dia da LOJA (a mesma conta dos lembretes de cobrança)", () => {
    // venceu em 22/12 às 15:00 em São Paulo (18:00 UTC): a carência acaba em 25/12
    expect(fimDaCarencia("2026-12-22T18:00:00Z", FUSO)).toBe("25/12");
    // 22:30 em São Paulo de 22/12 já é 23/12 em UTC: o dia continua o da loja (25/12, não 26/12)
    expect(fimDaCarencia("2026-12-23T01:30:00Z", FUSO)).toBe("25/12");
    // virada de mês e de ano
    expect(fimDaCarencia("2026-12-30T15:00:00Z", FUSO)).toBe("02/01");
    // 03:30 UTC: em Manaus ainda é a véspera
    expect(fimDaCarencia("2026-12-23T03:30:00Z", "America/Manaus")).toBe("25/12");
    expect(fimDaCarencia("2026-12-23T03:30:00Z", FUSO)).toBe("26/12");
  });

  it("sem data ou com data inválida, null", () => {
    for (const v of [null, undefined, "", "não é data"]) expect(fimDaCarencia(v, FUSO)).toBeNull();
  });

  it("a linha da carência diz o dia quando o painel sabe a data, e a frase sem data quando não sabe", () => {
    const com = itensDeProntidao(PLANO, estado("GRACE"), FUSO, "2026-12-22T18:00:00Z");
    expect(com).toHaveLength(1);
    expect(com[0]!.texto).toBe(
      "Pagamento pendente: o agendamento online está pausado; a agenda no painel continua. Se o pagamento não for regularizado, em 25/12 a conta passa a perfil Vitrine (sem agenda).",
    );
    for (const v of [null, undefined, "x"]) {
      const sem = itensDeProntidao(PLANO, estado("GRACE"), FUSO, v);
      expect(sem[0]!.texto).toContain(
        "passada a carência a conta passa a perfil Vitrine (sem agenda)",
      );
      expect(sem[0]!.texto).not.toMatch(/\d\d\/\d\d/);
    }
  });

  it("a data só entra na carência (o modo de leitura e o teste não a mostram)", () => {
    const leitura = itensDeProntidao(PLANO, estado("RESTRICTED"), FUSO, "2026-12-22T18:00:00Z");
    expect(leitura[0]!.texto).not.toMatch(/\d\d\/\d\d/);
    const teste = itensDeProntidao(PLANO, estado("TRIAL"), FUSO, "2026-12-22T18:00:00Z");
    expect(teste.map((i) => i.texto).join(" ")).not.toMatch(/\d\d\/\d\d/);
  });
});

/**
 * Nenhum motivo da RPC pode aparecer CRU (em inglês) no aviso: este teste lê as funções no esquema (a última
 * definição de cada uma nas migrações) e reprova se algum motivo que elas podem devolver não tiver texto em
 * MOTIVOS. Um motivo novo numa migração sem texto aqui derruba o teste, em vez de vazar para a dona.
 */
describe("todo motivo que as RPCs de prontidão podem devolver tem texto", () => {
  const pasta = join(process.cwd(), "supabase", "migrations");
  const arquivos = readdirSync(pasta)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  /** O corpo da ÚLTIMA definição da função (de CREATE ... FUNCTION até o fim do $function$ ou $$). */
  function corpoDaUltimaDefinicao(funcao: string): string {
    let achado = "";
    for (const f of arquivos) {
      const sql = readFileSync(join(pasta, f), "utf8");
      const re = new RegExp(
        `CREATE (?:OR REPLACE )?FUNCTION public\\.${funcao}\\([^]*?\\n(\\$function\\$|\\$\\$);`,
        "g",
      );
      for (const m of sql.matchAll(re)) achado = m[0];
    }
    return achado;
  }

  function motivosDe(funcao: string): string[] {
    const corpo = corpoDaUltimaDefinicao(funcao);
    expect(corpo.length, `definição de ${funcao} nas migrações`).toBeGreaterThan(200);
    return [...corpo.matchAll(/array_append\(\s*_?v?_?missing,\s*'([a-z_]+)'\s*\)/g)].map(
      (m) => m[1]!,
    );
  }

  it.each(["shop_ready_for_bookings", "barber_onboarding_readiness"])(
    "%s: cada motivo tem texto em MOTIVOS",
    (funcao) => {
      const motivos = [...new Set(motivosDe(funcao))];
      expect(motivos.length).toBeGreaterThan(2);
      const semTexto = motivos.filter((m) => !MOTIVOS[m]);
      expect(semTexto, `motivos sem texto (vazariam em inglês): ${semTexto.join(", ")}`).toEqual(
        [],
      );
    },
  );

  it("a varredura enxerga os motivos conhecidos (não passa vazia por causa de uma regex)", () => {
    const todos = new Set([
      ...motivosDe("shop_ready_for_bookings"),
      ...motivosDe("barber_onboarding_readiness"),
    ]);
    for (const esperado of [
      "plan_not_active",
      "plan_no_online_booking",
      "no_location",
      "shop_not_found",
      "business_contact_incomplete",
      "no_bookable_service_assignment",
    ])
      expect(todos.has(esperado), esperado).toBe(true);
  });

  it("todo texto de MOTIVOS é em português, tem destino e ação (nada de código em inglês)", () => {
    for (const [codigo, m] of Object.entries(MOTIVOS)) {
      expect(m.texto, codigo).not.toMatch(/\b(plan|shop|no|not|business|invalid)_[a-z_]+/);
      expect(m.para.startsWith("/admin"), codigo).toBe(true);
      expect(m.acao.length, codigo).toBeGreaterThan(2);
    }
  });
});
