import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* 1.206 fatia 3: a fila da plataforma e o aviso ao estabelecimento. */
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { Route } = await import("@/routes/_authenticated/platform.denuncias");
const { AvisoDoPerfil } = await import("@/components/admin/aviso-do-perfil");
const { default: axe } = await import("axe-core");
const Pagina = (Route as unknown as { options: { component: () => React.ReactElement } }).options
  .component;

const denuncia = (id: string, motivo = "golpe") => ({
  id,
  motivo,
  texto: `relato ${id}`,
  contato: null,
  contato_apaga_em: null,
  situacao: "aberta",
  desfecho: null,
  criada_em: "2026-12-20T12:00:00Z",
  encerrada_em: null,
  atos: [],
});
const fila = {
  perfis: [
    {
      profile_id: "p1",
      total: 2,
      slug: "loja",
      shop_id: "s1",
      estabelecimento: "Loja Um",
      escondido: false,
      horarios_com_sinal: 3,
      denuncias: [denuncia("d1")],
      proxima: { em: "2026-12-20T12:00:00.123456+00:00", id: "d1" },
    },
  ],
  proxima: null,
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (nome: string) => {
    if (nome === "brizu_denuncias_listar") return { data: fila, error: null };
    if (nome === "brizu_denuncias_do_perfil")
      return { data: { denuncias: [denuncia("d2")], proxima: null }, error: null };
    return { data: { ok: true }, error: null };
  });
});

describe("fila de denúncias", () => {
  it("agrupa por perfil, continua do cursor e não tem violação de acessibilidade", async () => {
    const { container } = render(<Pagina />);
    await screen.findByText("Loja Um");
    expect(screen.getByText("2 denúncias")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mais denúncias deste perfil" }));
    await screen.findByText("relato d2");
    expect(rpc).toHaveBeenCalledWith("brizu_denuncias_do_perfil", {
      _profile_id: "p1",
      _encerradas: false,
      _depois_em: "2026-12-20T12:00:00.123456+00:00",
      _depois_id: "d1",
    });
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it("esconder avisa do sinal pago, exige o texto e já marca o bloqueio para golpe", async () => {
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: "Esconder perfil" }));
    const janela = screen.getByRole("dialog");
    expect(janela.textContent).toContain("Há 3 horários futuros com sinal pago");
    const confirmar = within(janela).getByRole("button", { name: "Esconder o perfil" });
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    expect(within(janela).getByRole("checkbox").getAttribute("aria-checked")).toBe("true");
    fireEvent.change(within(janela).getByLabelText("O que o estabelecimento precisa corrigir"), {
      target: { value: "use o nome do seu salão" },
    });
    fireEvent.click(confirmar);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_perfil_esconder", {
        _denuncia_id: "d1",
        _bloquear_agendamento: true,
        _o_que_corrigir: "use o nome do seu salão",
      }),
    );
  });
});

describe("pedido LGPD de quem denunciou", () => {
  it("só apaga depois da confirmação, pelo contato consultado", async () => {
    rpc.mockImplementation(async (nome: string) =>
      nome === "lgpd_denuncias_do_contato"
        ? { data: [{ perfil: "loja", criada_em: "2026-12-20T12:00:00Z" }], error: null }
        : { data: fila, error: null },
    );
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Pagina />);
    fireEvent.change(await screen.findByLabelText("E-mail ou WhatsApp que a pessoa deixou"), {
      target: { value: "Ana@Exemplo.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    const apagar = await screen.findByRole("button", { name: "Apagar o contato e o texto" });
    const pedidos = () =>
      rpc.mock.calls.filter(
        ([nome, a]) => nome === "lgpd_denuncias_do_contato" && (a as { _apagar: boolean })._apagar,
      );

    fireEvent.click(apagar);
    expect(confirmar.mock.calls[0]![0]).toContain("1 denúncia(s) de ana@exemplo.com");
    expect(pedidos()).toEqual([]);

    confirmar.mockReturnValue(true);
    fireEvent.click(apagar);
    await waitFor(() =>
      expect(pedidos()).toEqual([
        ["lgpd_denuncias_do_contato", { _contato: "ana@exemplo.com", _apagar: true }],
      ]),
    );
    confirmar.mockRestore();
  });
});

describe("aviso ao estabelecimento", () => {
  it("mostra o que a plataforma escreveu", async () => {
    rpc.mockResolvedValue({
      data: {
        escondido: {
          motivo: "golpe",
          o_que_corrigir: "tire a chave Pix da descrição",
          bloqueia_agendamento: true,
        },
        correcoes: [],
      },
      error: null,
    });
    render(<AvisoDoPerfil shopId="s1" />);
    expect((await screen.findByRole("status")).textContent).toContain(
      "tire a chave Pix da descrição",
    );
  });

  it("sem permissão (resposta nula) não mostra nada", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const { container } = render(<AvisoDoPerfil shopId="s1" />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
