// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpcDeContato } from "../setup/supabase-mock";

// Agendamento rápido: loja com muitos clientes. Antes, o seletor trazia os 200
// primeiros por nome e não havia busca: do 201º em diante não se marcava.
// 3661: o contato (telefone) não sai mais por leitura direta de `clients`; a
// busca passa pela função do servidor brizu_lista_de_clientes (filtra por nome
// ou telefone, pagina, devolve o contato). O mock replica esse filtro.

type Cliente = { id: string; name: string; phone: string };
const mocks = vi.hoisted(() => ({
  lojas: {} as Record<string, Array<{ id: string; name: string; phone: string }>>,
  // cada busca (não vazia) que foi ao servidor, com seus args
  rpcs: [] as Array<Record<string, unknown>>,
  segurar: null as null | string,
  falhar: null as null | string,
  soltar: [] as Array<() => void>,
  reservar: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/ui/dialog", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    DialogContent: Passa,
    DialogFooter: Passa,
    DialogHeader: Passa,
    DialogTitle: Passa,
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // serviço (e demais tabelas) continuam na leitura direta; só o contato mudou
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or", "filter", "order", "limit"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({
          data: [{ id: "svc-1", name: "Corte", price: 90, duration_minutes: 60 }],
          error: null,
        }).then(ok);
      return q;
    },
    // a busca de cliente passa por brizu_lista_de_clientes (filtra por nome ou
    // telefone, pagina por _tamanho e devolve o contato); o mock replica isso.
    rpc: (nome: string, args: Record<string, unknown>) => {
      if (nome !== "brizu_lista_de_clientes") return Promise.resolve({ data: null, error: null });
      const loja = String(args._shop_id);
      const busca = String(args._busca ?? "").trim();
      if (busca) mocks.rpcs.push(args);
      const m = rpcDeContato({
        listaDeClientes: (a) => {
          const base = mocks.lojas[a._shop_id] ?? [];
          const tamanho = Number(a._tamanho ?? 21);
          const t = String(a._busca ?? "").trim();
          let achados = base;
          if (t) {
            if (/^[\d\s()+.-]+$/.test(t)) {
              // telefone: só dígitos, contains; o 55 de colagem internacional sai
              let d = t.replace(/\D/g, "");
              if (t.startsWith("+55") || (d.startsWith("55") && d.length >= 12)) d = d.slice(2);
              achados = d ? base.filter((c) => c.phone.replace(/\D/g, "").includes(d)) : [];
            } else {
              // nome: contains, sem acento e sem caixa
              const semAcento = (s: string) =>
                s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
              const alvo = semAcento(t);
              achados = base.filter((c) => semAcento(c.name).includes(alvo));
            }
          }
          return { fichas: achados.slice(0, tamanho), proximo: null, total: achados.length };
        },
      });
      const resposta =
        mocks.falhar === loja
          ? { data: null, error: { message: "caiu" } }
          : m.brizu_lista_de_clientes!(args);
      // segurar uma resposta pela busca (telefone/nome) ou, sem busca, pela loja. O _busca do telefone vem CRU
      // (pode ter o 55 da colagem internacional), então a comparação normaliza os dois lados: senão um telefone
      // com 55 nunca casaria com o `segurar` nacional e a prova da resposta atrasada passaria vazia (sem segurar nada).
      const semDdi = (s: string) => {
        const d = s.replace(/\D/g, "");
        return d && (s.startsWith("+55") || (d.startsWith("55") && d.length >= 12))
          ? d.slice(2)
          : d || s;
      };
      const alvo = busca || loja;
      const presa =
        mocks.segurar !== null &&
        (mocks.segurar === alvo || semDdi(mocks.segurar) === semDdi(alvo));
      return presa
        ? new Promise((resolve) => mocks.soltar.push(() => resolve(resposta)))
        : Promise.resolve(resposta);
    },
  },
}));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackagesForService: () => Promise.resolve([]),
}));
vi.mock("@/lib/clientes/clients-quick-create", () => ({ findOrCreateClientByPhone: vi.fn() }));
vi.mock("@/lib/booking-admin.functions", () => ({ bookAppointmentAdmin: mocks.reservar }));
vi.mock("@/lib/google/google-calendar.functions", () => ({ syncAppointmentToGoogle: vi.fn() }));
vi.mock("@/lib/sofia/sofia-sales-conversion.functions", () => ({
  notifyBookingForConversion: vi.fn(),
}));

const { QuickBookingDialog } = await import("@/components/agenda/quick-booking-dialog");
const { useBuscaDeClientes } = await import("@/hooks/use-busca-de-clientes");

const clientes: Cliente[] = Array.from({ length: 250 }, (_, i) => {
  const n = String(i + 1).padStart(3, "0");
  return { id: `cli-${n}`, name: `Cliente ${n}`, phone: `11900000${n}` };
});
clientes.push({ id: "cli-joao", name: "João Último", phone: "21988887777" });

function dialogo(shopId: string) {
  return (
    <QuickBookingDialog
      fuso="America/Sao_Paulo"
      open
      onOpenChange={() => {}}
      shopId={shopId}
      date="2031-11-10"
      professionalId="prof-1"
      startTime="10:00"
      onCreated={() => {}}
    />
  );
}

const passar = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const campo = () => screen.getByRole("combobox", { name: "Cliente" });
const digitar = (texto: string) => fireEvent.change(campo(), { target: { value: texto } });
/** Só as opções da busca de cliente (o seletor de serviço é outro). */
const opcoes = () => screen.queryAllByRole("option").filter((o) => o.tagName !== "OPTION");
const nomes = () => opcoes().map((o) => o.textContent ?? "");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  mocks.lojas = { "loja-a": clientes, "loja-b": [{ id: "b1", name: "Bia", phone: "1" }] };
  mocks.rpcs = [];
  mocks.segurar = null;
  mocks.falhar = null;
  mocks.soltar = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("agendamento rápido: busca de cliente", () => {
  it("sem digitar mostra os 20 primeiros e diz para continuar digitando", async () => {
    render(dialogo("loja-a"));
    await passar();
    expect(opcoes()).toHaveLength(20);
    expect(screen.getByText("Há mais clientes: continue digitando para achar.")).toBeTruthy();
  });

  it("acha o 250º pelo nome e o João sem acento, pelo nome ou telefone, e o escolhe", async () => {
    render(dialogo("loja-a"));
    await passar();

    digitar("cliente 250");
    await passar(300);
    expect(nomes()).toEqual([expect.stringContaining("Cliente 250")]);

    digitar("joao");
    await passar(300);
    expect(nomes()).toEqual([expect.stringContaining("João Último")]);

    digitar("+55 21 98888-7777");
    await passar(300);
    expect(mocks.rpcs.at(-1)?._busca).toBe("+55 21 98888-7777");
    fireEvent.click(opcoes()[0]!);
    await passar();
    expect(screen.getByText("João Último", { selector: "strong" })).toBeTruthy();
    expect(nomes()[0]).toContain("(escolhido)");

    // o escolhido continua escrito mesmo quando a busca muda
    digitar("zzz");
    await passar(300);
    expect(screen.getByText("Nenhum cliente encontrado.")).toBeTruthy();
    expect(screen.getByText("João Último", { selector: "strong" })).toBeTruthy();
  });

  it("na opção ativa o telefone usa a cor do destaque, não o cinza de apoio", async () => {
    render(dialogo("loja-a"));
    await passar();
    const ativa = opcoes().find((o) => o.getAttribute("data-selected") === "true")!;
    expect(ativa.classList.contains("group")).toBe(true);
    expect(ativa.lastElementChild!.className).toContain(
      "group-data-[selected=true]:text-accent-foreground",
    );
  });

  it("o clique no rótulo Cliente leva ao campo de busca", async () => {
    render(dialogo("loja-a"));
    await passar();
    expect(document.activeElement).not.toBe(campo());
    fireEvent.click(screen.getByText("Cliente", { selector: "label:not([cmdk-label])" }));
    expect(document.activeElement).toBe(campo());
  });

  it("a lista de clientes tem nome em português", async () => {
    render(dialogo("loja-a"));
    expect(screen.getByRole("listbox", { name: "Clientes encontrados" })).toBeTruthy();
  });

  it("espera a pessoa parar de digitar antes de consultar", async () => {
    render(dialogo("loja-a"));
    await passar();
    for (const texto of ["j", "jo", "joa"]) {
      digitar(texto);
      await passar(100);
    }
    expect(mocks.rpcs).toHaveLength(0);
    await passar(300);
    expect(mocks.rpcs).toHaveLength(1);
  });

  it("resposta atrasada de um texto antigo não troca a lista do novo", async () => {
    render(dialogo("loja-a"));
    await passar();
    mocks.segurar = "11900000001";
    digitar("11900000001");
    await passar(300);
    // a resposta do texto antigo ficou MESMO presa (senão esta prova passaria vazia)
    expect(mocks.soltar.length).toBeGreaterThan(0);
    digitar("11900000002");
    await passar(300);
    expect(nomes()).toEqual([expect.stringContaining("Cliente 002")]);
    await act(async () => mocks.soltar.forEach((s) => s()));
    expect(nomes()).toEqual([expect.stringContaining("Cliente 002")]);
  });

  it("erro numa loja não aparece na outra", async () => {
    mocks.falhar = "loja-a";
    const tela = render(dialogo("loja-a"));
    await passar();
    expect(screen.getByRole("alert").textContent).toContain("os clientes");

    mocks.segurar = "loja-b";
    tela.rerender(dialogo("loja-b"));
    await passar();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("em nenhum desenho da troca aparecem lista ou erro da loja anterior", async () => {
    const vistos: Array<{ loja: string; erro: boolean; clientes: number }> = [];
    const gancho = renderHook(
      ({ loja }: { loja: string }) => {
        const busca = useBuscaDeClientes(true, loja, 0);
        vistos.push({ loja, erro: busca.erro, clientes: busca.clientes.length });
      },
      { initialProps: { loja: "loja-a" } },
    );
    await passar();
    mocks.segurar = "loja-b";
    gancho.rerender({ loja: "loja-b" });
    await passar();
    expect(vistos.filter((v) => v.loja === "loja-b" && v.clientes > 0)).toEqual([]);

    mocks.falhar = "loja-a";
    mocks.segurar = null;
    gancho.rerender({ loja: "loja-a" });
    await passar();
    expect(vistos.at(-1)).toMatchObject({ loja: "loja-a", erro: true });
    vistos.length = 0;
    mocks.segurar = "loja-b";
    gancho.rerender({ loja: "loja-b" });
    await passar();
    expect(vistos.filter((v) => v.erro)).toEqual([]);
  });

  it("troca de loja: nem lista nem escolhido da anterior", async () => {
    const tela = render(dialogo("loja-a"));
    await passar();
    fireEvent.click(opcoes()[0]!);
    await passar();

    mocks.segurar = "loja-b";
    tela.rerender(dialogo("loja-b"));
    await passar();
    expect(opcoes()).toHaveLength(0);
    expect(screen.queryByText("Cliente 001", { selector: "strong" })).toBeNull();

    await act(async () => mocks.soltar.forEach((s) => s()));
    expect(nomes()).toEqual([expect.stringContaining("Bia")]);
  });
});

const dialogoFechado = (
  <QuickBookingDialog
    fuso="America/Sao_Paulo"
    open={false}
    onOpenChange={() => {}}
    shopId="loja-a"
    date="2031-11-10"
    professionalId="prof-1"
    startTime="10:00"
    onCreated={() => {}}
  />
);

// 3423: o "Marcar retorno" de um atendimento concluído
it("aberto pelo retorno: vem com o cliente e o serviço, só nesta abertura e neste estabelecimento", async () => {
  mocks.reservar.mockResolvedValue({ ok: false, appointment_id: null, error: "forbidden" });
  const retorno = {
    loja: "loja-a",
    cliente: { id: "cli-joao", name: "João Último" },
    servicoId: "svc-1",
  };
  const tela = (muda: Partial<ComponentProps<typeof QuickBookingDialog>> = {}) => (
    <QuickBookingDialog
      fuso="America/Sao_Paulo"
      open
      onOpenChange={() => {}}
      shopId="loja-a"
      date="2031-11-10"
      professionalId="prof-1"
      startTime="10:00"
      onCreated={() => {}}
      retorno={retorno}
      {...muda}
    />
  );
  const joao = () => screen.queryByText("João Último", { selector: "strong" });
  const salvar = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await passar();
    await passar();
  };
  const r = render(tela());
  await passar();
  await salvar();
  expect(mocks.reservar.mock.lastCall![0].data).toMatchObject({
    client_id: "cli-joao",
    service_id: "svc-1",
    starts_at: "2031-11-10T13:00:00.000Z",
  });
  // quem troca o cliente fica com o que escolheu, também ao mudar o dia
  fireEvent.click(opcoes()[0]!);
  await passar();
  r.rerender(tela({ date: "2031-11-11" }));
  await salvar();
  expect(mocks.reservar.mock.lastCall![0].data).toMatchObject({ client_id: "cli-001" });

  // fechou sem salvar: um agendamento comum não herda ninguém
  r.rerender(tela({ open: false }));
  r.rerender(tela({ retorno: undefined }));
  await passar();
  expect(screen.queryByText("Cliente 001", { selector: "strong" })).toBeNull();
  mocks.reservar.mockClear();
  await salvar();
  expect(mocks.reservar).not.toHaveBeenCalled();

  // em outro estabelecimento, o cliente de lá não entra
  r.rerender(tela({ shopId: "loja-b" }));
  await passar();
  expect(joao()).toBeNull();
  r.rerender(tela());
  await passar();
  expect(joao()).toBeTruthy();
});

// F4: o "Agendar" do alerta humano chega com o telefone do WhatsApp (com o 55)
describe("agendamento rápido aberto com o telefone do alerta", () => {
  const comTelefone = (telefone: string) => (
    <QuickBookingDialog
      fuso="America/Sao_Paulo"
      open
      onOpenChange={() => {}}
      shopId="loja-a"
      date="2031-11-10"
      professionalId="prof-1"
      startTime="10:00"
      onCreated={() => {}}
      telefoneInicial={telefone}
    />
  );

  it("cliente conhecido: já aparece na busca", async () => {
    render(comTelefone("5521988887777"));
    await passar();
    await passar(1000);
    expect((campo() as HTMLInputElement).value).toBe("21988887777");
    expect(nomes().join()).toContain("João Último");
    expect(screen.queryByLabelText("Nome")).toBeNull();
  });

  it("número novo: abre o cadastro com o telefone preenchido", async () => {
    render(comTelefone("5531977776666"));
    await passar();
    await passar(1000);
    await passar();
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe("(31) 97777-6666");
    expect((screen.getByLabelText("Nome") as HTMLInputElement).value).toBe("");
  });

  it("reaberto depois de a ficha existir, não decide pela busca da vez anterior", async () => {
    const tela = render(comTelefone("5531977776666"));
    await passar();
    await passar(1000);
    await passar();
    expect(screen.getByLabelText("Telefone")).toBeTruthy();
    tela.rerender(dialogoFechado);
    mocks.lojas["loja-a"] = [...clientes, { id: "novo", name: "Nova", phone: "31977776666" }];
    mocks.segurar = "31977776666";
    tela.rerender(comTelefone("5531977776666"));
    await passar(1000);
    // o telefone veio com 55 (colagem do WhatsApp): a resposta ficou MESMO presa apesar disso
    expect(mocks.soltar.length).toBeGreaterThan(0);
    // a consulta ainda não respondeu: nada de cadastro
    expect(screen.queryByLabelText("Telefone")).toBeNull();
    await act(async () => mocks.soltar.splice(0).forEach((s) => s()));
    await passar(1000);
    expect(nomes().join()).toContain("Nova");
    expect(screen.queryByLabelText("Telefone")).toBeNull();
  });

  it("lista vazia de um texto anterior não abre o cadastro do telefone que tem ficha", async () => {
    mocks.segurar = "21988887777";
    render(comTelefone("5521988887777"));
    await passar();
    await passar(1000);
    // a busca do telefone (com 55) ficou MESMO presa — senão a prova abaixo não provaria nada
    expect(mocks.soltar.length).toBeGreaterThan(0);
    // a pessoa procura outra coisa, não acha, e volta ao telefone
    digitar("zzz");
    await passar(1000);
    expect(opcoes()).toHaveLength(0);
    digitar("21988887777");
    await passar(1000);
    expect(screen.queryByLabelText("Telefone")).toBeNull();
  });

  it("o que a pessoa já digitou no cadastro não é trocado pelo telefone do alerta", async () => {
    mocks.segurar = "31977776666";
    render(comTelefone("5531977776666"));
    await passar();
    await passar(1000);
    // a busca do telefone (com 55) ficou MESMO presa: o que vem depois é a resposta atrasada, não a inicial
    expect(mocks.soltar.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "+ Cadastrar novo" }));
    fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "11988887777" } });
    const digitado = (screen.getByLabelText("Telefone") as HTMLInputElement).value;
    await act(async () => mocks.soltar.splice(0).forEach((s) => s()));
    await passar(1000);
    await passar();
    expect((screen.getByLabelText("Telefone") as HTMLInputElement).value).toBe(digitado);
  });

  it("voltando à busca depois, o cadastro não reabre sozinho", async () => {
    render(comTelefone("5531977776666"));
    await passar();
    await passar(1000);
    await passar();
    fireEvent.click(screen.getByRole("button", { name: "Selecionar existente" }));
    await passar(1000);
    expect(screen.queryByLabelText("Telefone")).toBeNull();
  });
});
