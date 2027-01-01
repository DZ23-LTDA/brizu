import { describe, expect, it } from "vitest";
import { format } from "date-fns";
import { diaJaPassou, formatQuando, fusoValido, hojeNoFuso } from "@/lib/comum/datetime";

/*
 * TEC-15: data e hora do agendamento ficam no fuso da LOJA em todas as etapas
 * (escolha do dia, resumo, dados, confirmação e rascunho restaurado), não no do
 * navegador. O instante UTC enviado ao servidor não muda.
 */
describe("fuso da loja no agendamento (TEC-15)", () => {
  const INSTANTE = "2026-12-09T01:30:00.000Z"; // 08/12 22:30 em São Paulo

  it("o 'Quando' mostra o dia e a hora da loja, não os do UTC", () => {
    expect(formatQuando(INSTANTE, "America/Sao_Paulo")).toBe("08/12/2026 às 22:30");
    expect(formatQuando(INSTANTE, "UTC")).toBe("09/12/2026 às 01:30");
  });

  it("'hoje' é o dia de calendário da loja, mesmo com o relógio UTC já no dia seguinte", () => {
    const hoje = hojeNoFuso("America/Sao_Paulo", new Date(INSTANTE));
    expect(format(hoje, "yyyy-MM-dd")).toBe("2026-12-08");
    expect(hoje.getDay()).toBe(2); // terça-feira
    expect(format(hojeNoFuso("UTC", new Date(INSTANTE)), "yyyy-MM-dd")).toBe("2026-12-09");
  });

  it("fuso inválido na loja cai no padrão em vez de derrubar a tela", () => {
    expect(fusoValido("Lua/Base_Alfa")).toBe("America/Sao_Paulo");
    expect(fusoValido(null)).toBe("America/Sao_Paulo");
    expect(fusoValido("America/Manaus")).toBe("America/Manaus");
    expect(formatQuando(INSTANTE, "Lua/Base_Alfa")).toBe("08/12/2026 às 22:30");
  });

  it("data escolhida antes da meia-noite da loja vira 'passada' depois dela", () => {
    const escolhida = hojeNoFuso("America/Sao_Paulo", new Date("2026-12-09T02:59:00.000Z")); // 08/12
    const antes = format(
      hojeNoFuso("America/Sao_Paulo", new Date("2026-12-09T02:59:00.000Z")),
      "yyyy-MM-dd",
    );
    const depois = format(
      hojeNoFuso("America/Sao_Paulo", new Date("2026-12-09T03:01:00.000Z")),
      "yyyy-MM-dd",
    );
    expect(diaJaPassou(escolhida, antes)).toBe(false);
    expect(diaJaPassou(escolhida, depois)).toBe(true);
  });

  it("a página de agendar invalida a data escolhida quando o dia da loja passa", async () => {
    const { readFileSync } = await import("node:fs");
    const pagina = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
    // só com a loja (e o fuso dela) carregada; o "hoje" é calculado no fuso efetivo
    expect(pagina).toMatch(/if \(!date \|\| !fusoDaLoja\) return;/);
    expect(pagina).toMatch(
      /hojeNoFuso\(fusoDaLoja\)[\s\S]*?if \(!diaJaPassou\(date, hojeDaLoja\)\) return;[\s\S]*?setDate\(null\);\s*setSlot\(null\);/,
    );
  });

  it("rascunho antigo (dia gravado no fuso do navegador) volta no dia da loja, pelo instante", async () => {
    const { dataEfetivaDoRascunho, rascunhoComDataRuim } =
      await import("@/lib/comum/data-do-rascunho");
    // navegador em UTC às 22:30 de São Paulo gravava o dia SEGUINTE (09/12)
    const antigo = { date: "2026-12-09", time: INSTANTE };
    const dia = dataEfetivaDoRascunho(antigo, "America/Sao_Paulo");
    expect(dia && format(dia, "yyyy-MM-dd")).toBe("2026-12-08");
    expect(dia?.getHours()).toBe(12);
    // o dia do instante é o que confere se a loja abre: 08/12 é terça (2)
    expect(rascunhoComDataRuim(antigo, [2], "America/Sao_Paulo")).toBe(true);
    expect(rascunhoComDataRuim(antigo, [3], "America/Sao_Paulo")).toBe(false);
    // sem o fuso da loja (ainda carregando) ou sem horário, vale o dia gravado
    expect(format(dataEfetivaDoRascunho(antigo, null)!, "yyyy-MM-dd")).toBe("2026-12-09");
    expect(
      format(dataEfetivaDoRascunho({ date: "2026-12-09" }, "America/Sao_Paulo")!, "yyyy-MM-dd"),
    ).toBe("2026-12-09");
    // horário inválido não manda: vale o dia gravado; dia inválido sem horário = null
    expect(
      format(
        dataEfetivaDoRascunho({ date: "2026-12-09", time: "lixo" }, "America/Sao_Paulo")!,
        "yyyy-MM-dd",
      ),
    ).toBe("2026-12-09");
    expect(dataEfetivaDoRascunho({ date: "2026-02-31" }, "America/Sao_Paulo")).toBeNull();
    // a hora restaurada é a da loja, a mesma do instante enviado ao servidor
    expect(formatQuando(antigo.time, "America/Sao_Paulo")).toBe("08/12/2026 às 22:30");
  });

  it("só um instante completo, com fuso explícito, vale como horário do rascunho", async () => {
    const { instanteDoRascunho } = await import("@/lib/comum/data-do-rascunho");
    // o formato do servidor (starts_at) e o de toISOString
    expect(instanteDoRascunho("2026-12-09T01:30:00+00:00")?.toISOString()).toBe(INSTANTE);
    expect(instanteDoRascunho(INSTANTE)?.toISOString()).toBe(INSTANTE);
    expect(instanteDoRascunho("2026-12-08T22:30:00-03:00")?.toISOString()).toBe(INSTANTE);
    // data sem hora seria meia-noite UTC (21:00 da véspera em São Paulo); hora sem
    // fuso seria lida no fuso do navegador: os dois trariam o dia errado
    for (const ruim of ["2026-12-09", "2026-12-09T01:30:00", "lixo", "", 42, null, undefined]) {
      expect(instanteDoRascunho(ruim)).toBeNull();
    }
    expect(instanteDoRascunho("2026-13-40T99:99:00Z")).toBeNull();
    // dia que não existe no calendário: o navegador rolaria para 3 de março
    expect(instanteDoRascunho("2026-02-31T10:00:00Z")).toBeNull();
    // hora 24 (o Date rolaria o dia), minuto ou segundo fora da faixa, fuso sem
    // dois-pontos (leitura depende do motor), ano que não é de agendamento
    for (const ruim of [
      "2026-12-09T24:00:00Z",
      "2026-12-09T10:60:00Z",
      "2026-12-09T10:00:60Z",
      "2026-12-09T10:00:00+0300",
      "2026-12-09T10:00:00+03",
      "0026-12-09T10:00:00Z",
    ]) {
      expect(instanteDoRascunho(ruim), ruim).toBeNull();
    }
    expect(instanteDoRascunho("2028-02-29T10:00:00Z")?.toISOString()).toBe(
      "2028-02-29T10:00:00.000Z",
    );
    // microssegundos do Postgres: lidos até o milissegundo, o horário é o mesmo
    expect(instanteDoRascunho("2026-12-09T01:30:00.123456+00:00")?.toISOString()).toBe(
      "2026-12-09T01:30:00.123Z",
    );
  });

  it("a duração do horário só vale como número de minutos positivo e finito", async () => {
    const { duracaoDoRascunho } = await import("@/lib/comum/data-do-rascunho");
    expect(duracaoDoRascunho(30)).toBe(30);
    expect(duracaoDoRascunho(1440)).toBe(1440);
    // 1e308 é finito, mas o fim do horário não seria uma data representável
    for (const ruim of [
      0,
      -15,
      30.5,
      1441,
      1e308,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "30",
      null,
      undefined,
    ]) {
      expect(duracaoDoRascunho(ruim)).toBeNull();
    }
  });

  it("a etapa de confirmação só volta com o fuso da loja, o horário e a duração válidos", async () => {
    const { rascunhoProntoParaConfirmar } = await import("@/lib/comum/data-do-rascunho");
    // rascunho antigo: dia do navegador UTC (09/12, quarta), instante de 08/12 22:30
    // em São Paulo (terça). Com a loja fechada às terças, não pode confirmar...
    const antigo = { date: "2026-12-09", time: INSTANTE, duration: 30 };
    expect(rascunhoProntoParaConfirmar(antigo, [2], "America/Sao_Paulo")).toBe(false);
    // ...nem antes de o fuso da loja carregar (o dia do navegador diria "quarta, aberta")
    expect(rascunhoProntoParaConfirmar(antigo, [2], null)).toBe(false);
    expect(rascunhoProntoParaConfirmar(antigo, [3], null)).toBe(false);
    // com o fuso e o dia aberto, volta
    expect(rascunhoProntoParaConfirmar(antigo, [3], "America/Sao_Paulo")).toBe(true);
    // horário inválido ou só data: escolhe o horário de novo
    expect(
      rascunhoProntoParaConfirmar(
        { date: "2026-12-09", time: "lixo", duration: 30 },
        [],
        "America/Sao_Paulo",
      ),
    ).toBe(false);
    expect(
      rascunhoProntoParaConfirmar(
        { date: "2026-12-09", time: "2026-12-09", duration: 30 },
        [],
        "UTC",
      ),
    ).toBe(false);
    // horário válido sem duração válida: a confirmação não teria o horário montado
    for (const duration of [undefined, null, 0, -30, Number.NaN, "30"]) {
      expect(rascunhoProntoParaConfirmar({ ...antigo, duration }, [3], "America/Sao_Paulo")).toBe(
        false,
      );
    }
  });

  it("a página usa as regras do rascunho em vez de decidir por conta própria", async () => {
    const { readFileSync } = await import("node:fs");
    const pagina = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
    expect(pagina).toMatch(/dataEfetivaDoRascunho\(draft, fusoDoRascunho\)/);
    expect(pagina).not.toMatch(/dataDoRascunho\(draft\.date\)/);
    // os dois caminhos de login (logada ao chegar e acabou de entrar) passam pela
    // mesma função, com o fuso da loja; o gancho de sessão chama-a nos dois
    expect(
      pagina.match(/rascunhoProntoParaConfirmar\(draft, diasFechados, fusoDaLoja, datasAbertas\)/g)
        ?.length,
    ).toBe(1);
    // o login só PEDE a confirmação; quem decide é o efeito com o estado atual de
    // horário, profissional e serviço (a etapa 6 só se desenha com eles)
    expect(pagina).toMatch(
      /rascunhoProntoParaConfirmar\(draft, diasFechados, fusoDaLoja, datasAbertas\)\s*\)\s*\{\s*setPedeConfirmacao\(true\);/,
    );
    expect(pagina).toMatch(/useSessaoDoAgendar\(promoverRascunho\)/);
    const gancho = readFileSync("src/components/booking-wizard/sessao-do-agendar.ts", "utf8");
    expect(gancho).toMatch(/if \(event === "SIGNED_IN"\) aoEntrar\(\);/);
    expect(gancho).toMatch(/if \(data\.session\?\.user\) aoEntrar\(\);/);
    // a decisão (horário, profissional, duração do serviço atual e loja carregando)
    // tem teste de comportamento em tests/unit/decisoes-do-assistente.test.ts (R21)
    expect(pagina).toMatch(/const decisao = decidirPedidoDeConfirmacao\(\{/);
    expect(pagina).toMatch(/if \(decisao === "atender"\) setStep\(6\);/);
    expect(pagina).toMatch(/duracaoDoServicoMin: service\?\.duration_minutes \?\? null/);
    // a duração restaurada tem de ser a do serviço com o profissional hoje (o servidor recusa outro fim)
    expect(pagina).toMatch(
      /duracao ===\s*servicoComValor\(draftService, precosDaLoja, draft\.professionalId\)\.duration_minutes/,
    );
    expect(pagina).toMatch(/instante && duracao && duracaoConfere && draft\.time/);
    // o horário restaurado passa pela validação estrita; nada de new Date(draft.time)
    expect(pagina).toMatch(/instanteDoRascunho\(draft\.time\)/);
    expect(pagina).toMatch(/duracaoDoRascunho\(draft\.duration\)/);
    expect(pagina).not.toMatch(/new Date\(draft\.time\)/);
    // a restauração só promove a etapa 6 com o horário montado e a mesma regra do login
    expect(pagina).toMatch(
      /slotDoRascunho &&\s*draftProfessional &&\s*rascunhoProntoParaConfirmar\(\s*draft,\s*diasFechadosRef\.current,\s*fusoDoRascunho,\s*datasAbertasRef\.current,?\s*\)/,
    );
  });

  it("o dia gerado fica ao meio-dia: o mesmo dia de calendário em qualquer fuso do navegador", () => {
    expect(hojeNoFuso("America/Sao_Paulo", new Date(INSTANTE)).getHours()).toBe(12);
  });

  it("as telas do assistente usam o fuso da loja, não format() do navegador", async () => {
    const { readFileSync } = await import("node:fs");
    const passos = readFileSync("src/components/booking-wizard/BookingWizardSteps.tsx", "utf8");
    const pagina = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
    expect(passos).not.toMatch(/format\(slot\.start, "dd\/MM\/yyyy"\)/);
    expect(passos).toMatch(/hojeNoFuso\(tz, new Date\(agora\)\)/);
    expect(pagina).not.toMatch(/format\(new Date\(draft\.time\), "HH:mm"\)/);
  });
});
