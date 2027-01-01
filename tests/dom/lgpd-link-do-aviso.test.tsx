/** O link do aviso por WhatsApp abre o pedido de apagar, sem login e sem ninguém do estabelecimento (1.219). */
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { correcaoSegueAberta } from "@/lib/atendimento/mensagens-whatsapp";
import { VI_O_DOCUMENTO } from "@/lib/lgpd/textos-dos-pedidos";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    ...opcoes,
    useLoaderData: () => ({ loja: { slug: "salao-da-ana", nome: "Salão da Ana" } }),
  }),
  Link: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/public/public-layout", () => ({
  PublicLayout: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/public/controlador-dados", () => ({ ControladorDados: () => null }));
vi.mock("@/lib/lgpd/pedido-sem-conta.functions", () => ({
  enviarCodigoDeExclusao: vi.fn(),
  pedirExclusaoPeloTelefone: vi.fn(),
}));
vi.mock("@/lib/lgpd/pedidos.functions", () => ({ FALHA_PEDIDO: "falha" }));
vi.mock("@/lib/loja/barber-catalog.server", () => ({
  searchBarberCatalog: vi.fn(),
  getIdentidadeDaLojaPublicada: vi.fn(),
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));

import { Route } from "@/routes/lgpd";

const Pagina = (Route as unknown as { component: ComponentType }).component;
afterEach(cleanup);

it("os dois textos aprovados pela dona, palavra por palavra", () => {
  expect(VI_O_DOCUMENTO).toBe("Vi um documento com foto. Não guarde a foto nem o número.");
  expect(correcaoSegueAberta("[link]")).toBe(
    "Não há ninguém do estabelecimento para responder agora. Seu pedido de correção continua aberto. Se preferir, você pode pedir para apagar seus dados em [link]: isso não depende do estabelecimento.",
  );
});

it("o link chega ao formulário com o estabelecimento escolhido e apagar já marcado", () => {
  render(<Pagina />);
  expect(document.getElementById("apagar-meus-dados")?.closest("section")?.id).toBe("pedir");
  expect(screen.getByText("Salão da Ana")).toBeTruthy();
  expect(screen.getByLabelText("Apagar meus dados")).toHaveProperty("checked", true);
  expect(screen.getByRole("button", { name: "Enviar código" })).toBeTruthy();
});
