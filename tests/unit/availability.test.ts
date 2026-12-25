/**
 * Testes do motor único de disponibilidade.
 * Mocka @/integrations/supabase/client.server (dynamic import).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

// Mock hoisted: substitui o supabaseAdmin que o módulo carrega dinamicamente.
let fixtures: TableFixtures = {};
let opcoesDoMock: Parameters<typeof makeSupabaseMock>[1];
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return makeSupabaseMock(
      {
        shops: [{ id: "s1", timezone: "America/Sao_Paulo" }],
        ...fixtures,
      },
      opcoesDoMock,
    );
  },
}));

// Dia de teste = sábado 2026-07-04 (weekday=6 em America/Sao_Paulo).
// Escolhido no futuro para que slots não sejam descartados como "passado".
const DATE = "2026-07-04";
const WEEKDAY = 6;

function isoOnDay(hhmm: string): string {
  return new Date(`${DATE}T${hhmm}:00-03:00`).toISOString();
}

function loadAvailability() {
  // Re-import a cada teste para refletir env/fixtures atuais.
  return import("@/lib/availability.server").then((m) => m.computeShopAvailability);
}

beforeEach(() => {
  fixtures = {};
  opcoesDoMock = undefined;
  // Fixamos o tempo em 2026-07-01 para garantir que 2026-07-04 seja futuro.
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-01T00:00:00-03:00"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("computeShopAvailability", () => {
  it("data fora do calendário (2026-02-31, formato errado): vazio com invalid_date, sem erro", async () => {
    const compute = await loadAvailability();
    for (const dateISO of ["2026-02-31", "2026-13-01", "04/07/2026", ""]) {
      const out = await compute({ shopId: "s1", dateISO, durationMinutes: 30 });
      expect(out.slots).toEqual([]);
      expect(out.notes).toEqual(["invalid_date"]);
    }
  });

  it("falha fechado quando não há business_hours configuradas", async () => {
    fixtures = {
      business_hours: [],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots).toEqual([]);
    expect(out.notes).toContain("business_hours_not_configured");
  });

  it("retorna shop_closed_this_weekday quando o dia está marcado como fechado", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: null, closes_at: null, closed: true, shop_id: "s1" },
        ...[1, 2, 3, 4, 5].map((w) => ({
          weekday: w,
          opens_at: "09:00",
          closes_at: "19:00",
          closed: false,
          shop_id: "s1",
        })),
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE });
    expect(out.slots).toEqual([]);
    expect(out.notes).toContain("shop_closed_this_weekday");
  });

  it("dia com abertura igual ao fechamento: sem horários e a MESMA nota do dia fechado, sem erro (F20)", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "10:00", closes_at: "10:00", closed: false, shop_id: "s1" },
        ...[1, 2, 3, 4, 5]
          .filter((w) => w !== WEEKDAY)
          .map((w) => ({
            weekday: w,
            opens_at: "09:00",
            closes_at: "19:00",
            closed: false,
            shop_id: "s1",
          })),
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE });
    expect(out.slots).toEqual([]);
    expect(out.notes).toContain("shop_closed_this_weekday");
    expect(out.notes).not.toContain("shop_timezone_invalid");
  });

  it("retorna no_active_professionals quando nenhum profissional está ativo", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "19:00", closed: false, shop_id: "s1" },
      ],
      professionals: [],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE });
    expect(out.notes).toContain("no_active_professionals");
    expect(out.slots).toEqual([]);
  });

  it("retorna professional_not_found quando filtra por profissional inexistente", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "19:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, professionalId: "ghost" });
    expect(out.notes).toContain("professional_not_found");
  });

  describe("com um serviço: só quem faz o serviço (professional_services)", () => {
    // Ana faz o corte; Bruno só a barba e está livre o dia todo. Sem filtro, o motor oferecia os
    // horários de Bruno para o corte, e a gravação pública recusava (professional_service_mismatch).
    const equipe = () => ({
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "11:00", closed: false, shop_id: "s1" },
      ],
      professionals: [
        { id: "p1", name: "Ana", shop_id: "s1", active: true },
        { id: "p2", name: "Bruno", shop_id: "s1", active: true },
      ],
      services: [
        { id: "corte", shop_id: "s1", duration_minutes: 30 },
        { id: "barba", shop_id: "s1", duration_minutes: 30 },
      ],
      professional_services: [
        { shop_id: "s1", professional_id: "p1", service_id: "corte" },
        { shop_id: "s1", professional_id: "p2", service_id: "barba" },
        // vínculo de OUTRA loja com o mesmo serviço não conta
        { shop_id: "s2", professional_id: "p2", service_id: "corte" },
      ],
      appointments: [],
      barber_schedule_blocks: [],
    });
    const deQuem = (slots: Array<{ professional_id: string }>) =>
      new Set(slots.map((s) => s.professional_id));

    it("sem profissional pedido: só os horários de quem tem o vínculo", async () => {
      fixtures = equipe();
      const compute = await loadAvailability();
      const out = await compute({ shopId: "s1", dateISO: DATE, serviceId: "corte" });
      expect(out.slots.length).toBeGreaterThan(0);
      expect(deQuem(out.slots)).toEqual(new Set(["p1"]));
    });

    const duracoes = (
      slots: Array<{ professional_id: string; starts_at: string; ends_at: string }>,
    ) =>
      Object.fromEntries(
        slots.map((s) => [
          s.professional_id,
          (Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60_000,
        ]),
      );
    const comDuracaoPropria = () => ({
      ...equipe(),
      professional_services: [
        { shop_id: "s1", professional_id: "p1", service_id: "corte", duration_minutes: 45 },
        { shop_id: "s1", professional_id: "p2", service_id: "corte", duration_minutes: null },
      ],
    });

    it("cada profissional com a própria duração; sem ela, a do serviço", async () => {
      fixtures = comDuracaoPropria();
      const compute = await loadAvailability();
      const out = await compute({ shopId: "s1", dateISO: DATE, serviceId: "corte" });
      expect(duracoes(out.slots)).toEqual({ p1: 45, p2: 30 });
      // a equipe no painel (sem exigir o vínculo) também vê a duração de cada um
      const painel = await compute({
        shopId: "s1",
        dateISO: DATE,
        serviceId: "corte",
        qualquerProfissionalDaLoja: true,
      });
      expect(duracoes(painel.slots)).toEqual({ p1: 45, p2: 30 });
    });

    it("duração pedida (remarcação) vale para todos, acima da própria", async () => {
      fixtures = comDuracaoPropria();
      const compute = await loadAvailability();
      const out = await compute({
        shopId: "s1",
        dateISO: DATE,
        serviceId: "corte",
        durationMinutes: 60,
      });
      expect(duracoes(out.slots)).toEqual({ p1: 60, p2: 60 });
    });

    it("profissional pedido que não faz o serviço: vazio com professional_not_found", async () => {
      fixtures = equipe();
      const compute = await loadAvailability();
      const out = await compute({
        shopId: "s1",
        dateISO: DATE,
        serviceId: "corte",
        professionalId: "p2",
      });
      expect(out.slots).toEqual([]);
      expect(out.notes).toEqual(["professional_not_found"]);
    });

    it("profissional pedido que faz o serviço: os horários dele", async () => {
      fixtures = equipe();
      const compute = await loadAvailability();
      const out = await compute({
        shopId: "s1",
        dateISO: DATE,
        serviceId: "corte",
        professionalId: "p1",
      });
      expect(deQuem(out.slots)).toEqual(new Set(["p1"]));
    });

    it("serviço sem nenhum vínculo (como list_public_booking_professionals): ninguém", async () => {
      fixtures = { ...equipe(), professional_services: [] };
      const compute = await loadAvailability();
      const out = await compute({ shopId: "s1", dateISO: DATE, serviceId: "corte" });
      expect(out.slots).toEqual([]);
      expect(out.notes).toEqual(["professional_not_found"]);
    });

    it("leitura do vínculo com erro: falha fechado (availability_dependency_error)", async () => {
      fixtures = equipe();
      opcoesDoMock = { erros: { "professional_services.select": { message: "fora do ar" } } };
      const compute = await loadAvailability();
      const out = await compute({ shopId: "s1", dateISO: DATE, serviceId: "corte" });
      expect(out.slots).toEqual([]);
      expect(out.notes).toEqual(["availability_dependency_error"]);
    });

    it("sem serviço: todos os ativos, como antes", async () => {
      fixtures = equipe();
      const compute = await loadAvailability();
      const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
      expect(deQuem(out.slots)).toEqual(new Set(["p1", "p2"]));
    });

    it("remarcação (duração gravada, qualquerProfissionalDaLoja): sem filtro e sem ler o vínculo", async () => {
      fixtures = equipe();
      // um erro na leitura do vínculo derrubaria a consulta: prova que ela nem acontece
      opcoesDoMock = { erros: { "professional_services.select": { message: "não deveria ler" } } };
      const compute = await loadAvailability();
      const out = await compute({
        shopId: "s1",
        dateISO: DATE,
        serviceId: "corte",
        professionalId: "p2",
        durationMinutes: 30,
        qualquerProfissionalDaLoja: true,
      });
      expect(deQuem(out.slots)).toEqual(new Set(["p2"]));
    });
  });

  it("gera slots a cada 30 min num expediente de 09:00–19:00", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "19:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    // 10h de janela / 30min = 20 slots (último 18:30 termina 19:00)
    expect(out.slots).toHaveLength(20);
    expect(out.slots[0].label).toBe("09:00");
    expect(out.slots[out.slots.length - 1].label).toBe("18:30");
  });

  it("descarta slots em conflito exato com um agendamento existente", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "12:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [
        {
          shop_id: "s1",
          professional_id: "p1",
          starts_at: isoOnDay("10:00"),
          ends_at: isoOnDay("10:30"),
          status: "confirmed",
        },
      ],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    const labels = out.slots.map((s) => s.label);
    expect(labels).not.toContain("10:00");
    // 09:30 (termina 10:00) e 10:30 devem permanecer
    expect(labels).toContain("09:30");
    expect(labels).toContain("10:30");
  });

  it("descarta slots sobrepostos parcialmente a agendamento existente", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "12:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [
        {
          shop_id: "s1",
          professional_id: "p1",
          starts_at: isoOnDay("10:15"),
          ends_at: isoOnDay("10:45"),
          status: "confirmed",
        },
      ],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    const labels = out.slots.map((s) => s.label);
    // 10:00–10:30 e 10:30–11:00 sobrepõem o appt 10:15–10:45
    expect(labels).not.toContain("10:00");
    expect(labels).not.toContain("10:30");
    expect(labels).toContain("09:30");
    // Após o conflito, motor varre em passos de 15min até achar 10:45 livre
    expect(labels).toContain("10:45");
  });

  it("respeita bloqueios globais (professional_id = null) e específicos", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "12:00", closed: false, shop_id: "s1" },
      ],
      professionals: [
        { id: "p1", name: "Ana", shop_id: "s1", active: true },
        { id: "p2", name: "Bob", shop_id: "s1", active: true },
      ],
      appointments: [],
      barber_schedule_blocks: [
        {
          shop_id: "s1",
          professional_id: null,
          starts_at: isoOnDay("09:00"),
          ends_at: isoOnDay("10:00"),
        },
      ],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    // 09:00 e 09:30 devem ser bloqueados para ambos
    const at = (label: string) => out.slots.filter((s) => s.label === label).length;
    expect(at("09:00")).toBe(0);
    expect(at("09:30")).toBe(0);
    expect(at("10:00")).toBe(2); // ambos profissionais
  });

  it("feriado fechado (bloqueio da loja inteira) zera os horários e diz o motivo", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "12:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [
        {
          shop_id: "s1",
          professional_id: null,
          starts_at: new Date(`${DATE}T00:00:00-03:00`).toISOString(),
          ends_at: new Date("2026-07-05T00:00:00-03:00").toISOString(),
          reason: `feriado_nacional:${DATE}`,
        },
      ],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots).toEqual([]);
    expect(out.notes).toEqual(["shop_closed_holiday"]);
  });

  it.each([
    ["feriado da cidade ou do estado", "feriado_regional"],
    ["outro dia fechado", "dia_fechado"],
  ])("%s (bloqueio da loja inteira) fecha o dia como o nacional", async (_nome, marca) => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "12:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [
        {
          shop_id: "s1",
          professional_id: null,
          starts_at: new Date(`${DATE}T00:00:00-03:00`).toISOString(),
          ends_at: new Date("2026-07-05T00:00:00-03:00").toISOString(),
          reason: `${marca}:${DATE}`,
        },
      ],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots).toEqual([]);
    // a loja fechou: nunca "o profissional não atende neste dia"
    expect(out.notes).toEqual(["shop_closed_holiday"]);
  });

  it("bloqueio da loja inteira com outro motivo não vira dia fechado", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "12:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [
        {
          shop_id: "s1",
          professional_id: null,
          starts_at: new Date(`${DATE}T00:00:00-03:00`).toISOString(),
          ends_at: new Date("2026-07-05T00:00:00-03:00").toISOString(),
          reason: "reforma",
        },
      ],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots).toEqual([]);
    expect(out.notes).not.toContain("shop_closed_holiday");
  });

  it("marca de feriado com intervalo parcial não zera o dia inteiro", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "11:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [
        {
          shop_id: "s1",
          professional_id: null,
          starts_at: isoOnDay("09:00"),
          ends_at: isoOnDay("10:00"),
          reason: `feriado_nacional:${DATE}`,
        },
      ],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.notes).not.toContain("shop_closed_holiday");
    expect(out.slots.map((s) => s.label)).toEqual(["10:00", "10:30"]);
  });

  it("bloqueio de feriado de um profissional só não fecha a loja", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "10:00", closed: false, shop_id: "s1" },
      ],
      professionals: [
        { id: "p1", name: "Ana", shop_id: "s1", active: true },
        { id: "p2", name: "Bob", shop_id: "s1", active: true },
      ],
      appointments: [],
      barber_schedule_blocks: [
        {
          shop_id: "s1",
          professional_id: "p1",
          starts_at: new Date(`${DATE}T00:00:00-03:00`).toISOString(),
          ends_at: new Date("2026-07-05T00:00:00-03:00").toISOString(),
          reason: `feriado_nacional:${DATE}`,
        },
      ],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.notes).not.toContain("shop_closed_holiday");
    expect(out.slots.every((s) => s.professional_id === "p2")).toBe(true);
    expect(out.slots.length).toBeGreaterThan(0);
  });

  it("recusa data passada antes de anunciar horários", async () => {
    fixtures = {
      business_hours: [
        { weekday: 1, opens_at: "09:00", closes_at: "19:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: "2020-01-06", durationMinutes: 30 });
    expect(out.slots).toEqual([]);
    expect(out.notes).toContain("booking_date_in_past");
  });

  it("recusa datas além do horizonte de 90 dias", async () => {
    fixtures = {
      business_hours: [
        { weekday: 5, opens_at: "09:00", closes_at: "19:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: "2026-10-02", durationMinutes: 30 });
    expect(out.slots).toEqual([]);
    expect(out.notes).toContain("booking_too_far_ahead");
  });

  it("trata closes_at = 00:00 como meia-noite do dia seguinte", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "22:00", closes_at: "00:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    // 22:00, 22:30, 23:00, 23:30 = 4 slots; 00:00 final = fechamento
    expect(out.slots).toHaveLength(4);
    expect(out.slots[out.slots.length - 1].label).toBe("23:30");
  });

  it("trata qualquer fechamento anterior à abertura como expediente noturno", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "22:00", closes_at: "02:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots).toHaveLength(8);
    expect(out.slots.map((slot) => slot.label)).toEqual([
      "22:00",
      "22:30",
      "23:00",
      "23:30",
      "00:00",
      "00:30",
      "01:00",
      "01:30",
    ]);
  });

  it("remove slots cobertos por hold ativo e bloqueio de calendário", async () => {
    fixtures = {
      business_hours: [
        { weekday: WEEKDAY, opens_at: "09:00", closes_at: "12:00", closed: false, shop_id: "s1" },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
      appointment_holds: [
        {
          shop_id: "s1",
          professional_id: "p1",
          starts_at: isoOnDay("09:30"),
          ends_at: isoOnDay("10:00"),
          expires_at: "2026-07-01T12:00:00.000Z",
        },
      ],
      calendar_busy_blocks: [
        {
          professional_id: "p1",
          start_time: isoOnDay("10:30"),
          end_time: isoOnDay("11:00"),
        },
      ],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots.map((slot) => slot.label)).toEqual(["09:00", "10:00", "11:00", "11:30"]);
  });

  it("converte a janela e os rótulos usando o fuso configurado na loja", async () => {
    fixtures = {
      shops: [{ id: "s1", timezone: "America/Manaus" }],
      business_hours: [
        {
          weekday: WEEKDAY,
          opens_at: "09:00",
          closes_at: "10:00",
          closed: false,
          shop_id: "s1",
        },
      ],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots.map((slot) => slot.label)).toEqual(["09:00", "09:30"]);
    expect(out.slots[0].starts_at).toBe("2026-07-04T13:00:00.000Z");
  });

  it("falha fechado quando o fuso da loja é inválido", async () => {
    fixtures = {
      shops: [{ id: "s1", timezone: "Invalid/Timezone" }],
      business_hours: [],
      professionals: [{ id: "p1", name: "Ana", shop_id: "s1", active: true }],
      appointments: [],
      barber_schedule_blocks: [],
    };
    const compute = await loadAvailability();
    const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30 });
    expect(out.slots).toEqual([]);
    expect(out.notes).toEqual(["shop_timezone_invalid"]);
  });
});
