import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Plataforma: o que falta apagar na Stripe e no Google (R64-G). Erro de leitura nunca parece "nada pendente".
const ler = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/lgpd/apagar-fora.functions", () => ({ lerFaltaApagarFora: ler }));

import { FaltaApagarFora } from "@/components/platform/falta-apagar-fora";

const LIGADAS = {
  clientes: {
    stripe_ligada: true,
    google_ligada: true,
    na_fila: 0,
    esperando: 0,
    com_falha: 0,
    sem_acesso: 0,
  },
  equipe: { ligada: true, pendentes: 0, presas: 0, sem_acesso: 0 },
  falhas: [],
};
const abrir = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <FaltaApagarFora />
    </QueryClientProvider>,
  );
beforeEach(() => ler.mockReset());
afterEach(cleanup);

it("nada pendente e tudo ligado", async () => {
  ler.mockResolvedValue(LIGADAS);
  abrir();
  expect(await screen.findByText("Nada pendente.")).toBeTruthy();
  expect(screen.queryByText(/Desligado/)).toBeNull();
});

it("soma clientes e equipe, sem contar a falha duas vezes, e diz o que está desligado", async () => {
  ler.mockResolvedValue({
    clientes: {
      ...LIGADAS.clientes,
      google_ligada: false,
      na_fila: 2,
      esperando: 1,
      com_falha: 3,
      sem_acesso: 4,
    },
    equipe: { ligada: false, pendentes: 5, presas: 1, sem_acesso: 2 },
    falhas: [],
  });
  abrir();
  await screen.findByText("na fila para apagar");
  expect(screen.getAllByRole("listitem").map((l) => l.textContent?.split(" ")[0])).toEqual([
    "6",
    "1",
    "4",
    "6",
  ]);
  expect(screen.getByText(/Desligado: Google, Google de quem saiu da equipe\./)).toBeTruthy();
});

it("ATAQUE: a leitura falha: não diz que está tudo apagado, e deixa tentar de novo", async () => {
  ler.mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce(LIGADAS);
  abrir();
  expect(await screen.findByText(/Não foi possível conferir/)).toBeTruthy();
  expect(screen.queryByText("Nada pendente.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nada pendente.")).toBeTruthy();
});

it("as falhas dizem onde olhar: o serviço, o estabelecimento, o motivo e o cadastro na Stripe", async () => {
  const link = "https://dashboard.stripe.com/test/customers/cus_1";
  ler.mockResolvedValue({
    ...LIGADAS,
    clientes: { ...LIGADAS.clientes, com_falha: 3 },
    falhas: [
      {
        tipo: "stripe_ficha",
        cadastro: "cus_1",
        link,
        estabelecimento: "Studio Prova",
        motivo: "resource_missing",
      },
      {
        tipo: "google_contato",
        cadastro: null,
        link: null,
        estabelecimento: null,
        motivo: "contato_500",
      },
    ],
  });
  abrir();
  expect(
    await screen.findByText(
      /Cadastro na Stripe, de Studio Prova: a Stripe não encontra este cadastro/,
    ),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "Abrir cus_1 na Stripe" }).getAttribute("href")).toBe(
    link,
  );
  expect(screen.getByText(/Contato no Google: o serviço não confirmou\./)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/contato_500|resource_missing|código/);
  expect(screen.getByText("Aparecem os 2 mais antigos.")).toBeTruthy();
  expect(screen.getByText(/lixeira da conta da pessoa até ser esvaziada/)).toBeTruthy();
});

it.each([
  ["stripe_ficha", "cadastro_nao_confere", /ligado a outra ficha de cliente/],
  [
    "stripe_conta",
    "cobrancas_demais",
    /Entre na Stripe: se não houver nada em aberto, apague o cadastro por lá/,
  ],
  [
    "stripe_ficha",
    "stripe_acesso_recusado",
    /a Stripe recusou o acesso: a conexão precisa ser refeita\. O Brizu tenta de novo\.\s*$/,
  ],
  ["google_contato", "contato_403", /peça à pessoa para conectar o Google outra vez/],
  ["google_equipe", "agenda_403", /recusou o acesso\. O Brizu tenta de novo\.\s*$/],
  ["google_evento", null, /o serviço não confirmou/],
])(
  "%s com %s: diz o que houve e o que fazer, sem mostrar o código",
  async (tipo, motivo, texto) => {
    ler.mockResolvedValue({
      ...LIGADAS,
      clientes: { ...LIGADAS.clientes, com_falha: 1 },
      falhas: [{ tipo, motivo, cadastro: null, link: null, estabelecimento: null }],
    });
    abrir();
    expect(await screen.findByText(texto)).toBeTruthy();
    if (motivo) expect(document.body.textContent).not.toContain(motivo);
  },
);
