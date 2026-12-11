import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Aviso de conflito com a agenda do Google (decisão E1, migração 20261124002320), com o
// AlertDialog de verdade do Radix: o botão de confirmar também fecha o diálogo, e esse
// fechamento não pode contar como cancelamento (a grade recarregava junto com o
// movimento confirmado).

// expediente da loja lido pelo aviso (só no motivo "expediente", com a loja)
const banco = vi.hoisted(() => ({
  dias: [] as Array<{ closed: boolean; opens_at: string | null; closes_at: string | null }>,
  // por loja (quando dado, vale no lugar de `dias`)
  diasDaLoja: {} as Record<
    string,
    Array<{ closed: boolean; opens_at: string | null; closes_at: string | null }>
  >,
  // "erro": a leitura volta com erro; "rejeita": a promessa é rejeitada
  falha: null as null | "erro" | "rejeita",
  lojas: [] as string[],
}));
// quem está no aviso: papéis da conta e contexto ativo (padrão: dona da loja-nova,
// reposto antes de cada teste)
const DONA_DA_LOJA_NOVA = {
  roles: ["owner"] as string[],
  active: { kind: "admin", role: "owner", shopId: "loja-nova" } as Record<string, unknown> | null,
  loading: false,
};
const pessoa = vi.hoisted(() => ({
  roles: [] as string[],
  active: null as Record<string, unknown> | null,
  loading: false,
}));
vi.mock("@/hooks/use-role", () => ({
  useRoles: () => ({ roles: pessoa.roles, loading: pessoa.loading }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ active: pessoa.active, loading: pessoa.loading }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q: Record<string, unknown> = {};
      let loja = "";
      q.select = () => q;
      q.eq = (_coluna: string, valor: string) => {
        loja = valor;
        banco.lojas.push(valor);
        return q;
      };
      q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => {
        if (banco.falha === "rejeita") return Promise.reject(new Error("rede")).then(ok, erro);
        if (banco.falha === "erro")
          return Promise.resolve({ data: null, error: { message: "falhou" } }).then(ok, erro);
        return Promise.resolve({ data: banco.diasDaLoja[loja] ?? banco.dias, error: null }).then(
          ok,
          erro,
        );
      };
      return q;
    },
  },
}));

const { ConfirmarConflitoGoogle, temDiaAberto } =
  await import("@/components/agenda/confirmar-conflito-google");
const { LINK_DO_EXPEDIENTE } = await import("@/components/agenda/caminho-do-horario");

function Tela({
  onConfirmar,
  onCancelar,
  motivo,
}: {
  onConfirmar: () => void;
  onCancelar: () => void;
  motivo?: "google" | "expediente";
}) {
  const [aberto, setAberto] = useState(true);
  return (
    <ConfirmarConflitoGoogle
      aberto={aberto}
      acao="mover"
      motivo={motivo}
      onCancelar={() => {
        setAberto(false);
        onCancelar();
      }}
      onConfirmar={() => {
        setAberto(false);
        onConfirmar();
      }}
    />
  );
}

beforeEach(() => {
  Object.assign(pessoa, DONA_DA_LOJA_NOVA);
});
afterEach(cleanup);

// loja sem nenhum dia aberto, aviso do expediente aberto para a loja-nova
async function avisoSemHorario() {
  banco.lojas = [];
  banco.falha = null;
  banco.diasDaLoja = {};
  banco.dias = [{ closed: true, opens_at: null, closes_at: null }];
  render(
    <ConfirmarConflitoGoogle
      aberto
      acao="marcar"
      motivo="expediente"
      lojaId="loja-nova"
      onCancelar={() => {}}
      onConfirmar={() => {}}
    />,
  );
  await screen.findByText(/Sua loja ainda não tem horário de funcionamento cadastrado\./);
}

describe("aviso de conflito com a agenda do Google", () => {
  it("mostra o aviso com as duas saídas", () => {
    render(<Tela onConfirmar={() => {}} onCancelar={() => {}} />);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("Mover mesmo assim?")).toBeTruthy();
    expect(
      screen.getByText(/Esse horário está ocupado na agenda do Google do profissional\./),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Voltar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mover mesmo assim" })).toBeTruthy();
  });

  it("confirmar chama só o confirmar (o fechamento não vira cancelamento)", () => {
    const onConfirmar = vi.fn();
    const onCancelar = vi.fn();
    render(<Tela onConfirmar={onConfirmar} onCancelar={onCancelar} />);
    fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
    expect(onConfirmar).toHaveBeenCalledTimes(1);
    expect(onCancelar).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("fora do expediente (20261124002370): o texto do expediente, não o do Google", () => {
    render(<Tela motivo="expediente" onConfirmar={() => {}} onCancelar={() => {}} />);
    expect(screen.getByText(/Esse horário está fora do expediente da loja\./)).toBeTruthy();
    expect(screen.queryByText(/agenda do Google/)).toBeNull();
    expect(screen.getByRole("button", { name: "Mover mesmo assim" })).toBeTruthy();
  });

  it("reaberto em sequência (expediente e depois Google): o Voltar da segunda vez cancela", async () => {
    const onConfirmar = vi.fn();
    const onCancelar = vi.fn();
    function Sequencia() {
      const [motivo, setMotivo] = useState<"google" | "expediente" | null>("expediente");
      return (
        <ConfirmarConflitoGoogle
          aberto={motivo !== null}
          acao="marcar"
          motivo={motivo ?? undefined}
          onCancelar={() => {
            setMotivo(null);
            onCancelar();
          }}
          onConfirmar={() => {
            onConfirmar();
            // a repetição volta com o aviso do Google: o diálogo reabre
            setMotivo(null);
            setTimeout(() => setMotivo("google"), 0);
          }}
        />
      );
    }
    render(<Sequencia />);
    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim" }));
    expect(onConfirmar).toHaveBeenCalledTimes(1);
    expect(onCancelar).not.toHaveBeenCalled();
    await screen.findByText(/agenda do Google do profissional/);
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(onCancelar).toHaveBeenCalledTimes(1);
    expect(onConfirmar).toHaveBeenCalledTimes(1);
  });

  it("loja sem nenhum dia aberto: diz que falta cadastrar o horário e leva até lá", async () => {
    banco.lojas = [];
    banco.dias = [
      { closed: true, opens_at: null, closes_at: null },
      // aberto sem horário não conta (a mesma regra do banco)
      { closed: false, opens_at: null, closes_at: "18:00" },
    ];
    render(
      <ConfirmarConflitoGoogle
        aberto
        acao="marcar"
        motivo="expediente"
        lojaId="loja-nova"
        onCancelar={() => {}}
        onConfirmar={() => {}}
      />,
    );
    await screen.findByText(/Sua loja ainda não tem horário de funcionamento cadastrado\./);
    // o caminho por papel carrega sob demanda
    const link = await screen.findByRole("link", { name: "Cadastrar o horário de funcionamento" });
    expect(link.getAttribute("href")).toBe(LINK_DO_EXPEDIENTE);
    expect(LINK_DO_EXPEDIENTE).toBe("/admin/configuracoes?aba=horarios");
    expect(banco.lojas).toEqual(["loja-nova"]);
    // a equipe continua podendo marcar (encaixe confirmado)
    expect(screen.getByRole("button", { name: "Marcar mesmo assim" })).toBeTruthy();
  });

  it.each([
    [
      "recepção desta loja",
      ["reception"],
      { kind: "admin", role: "reception", shopId: "loja-nova" },
    ],
    // Configurações é só da dona na matriz (OWNER_ONLY_PATHS): gerente também pede
    ["gerente desta loja", ["manager"], { kind: "admin", role: "manager", shopId: "loja-nova" }],
    [
      "dona de OUTRA loja, recepção nesta",
      ["owner", "reception"],
      { kind: "admin", role: "reception", shopId: "loja-nova" },
    ],
    [
      "contexto ativo de outra loja (dona lá)",
      ["owner"],
      { kind: "admin", role: "owner", shopId: "loja-x" },
    ],
  ])("%s: sem o link, pede a quem administra", async (_nome, roles, active) => {
    pessoa.roles = roles;
    pessoa.active = active;
    await avisoSemHorario();
    await screen.findByText(/Peça a quem administra a loja para cadastrar o horário\./);
    expect(screen.queryByRole("link")).toBeNull();
    // a confirmação continua valendo
    expect(screen.getByRole("button", { name: "Marcar mesmo assim" })).toBeTruthy();
  });

  it.each([
    ["dona desta loja", ["owner"], { kind: "admin", role: "owner", shopId: "loja-nova" }],
    ["super admin", ["super_admin"], null],
  ])("%s: leva à tela do horário", async (_nome, roles, active) => {
    pessoa.roles = roles;
    pessoa.active = active;
    await avisoSemHorario();
    const link = await screen.findByRole("link", { name: "Cadastrar o horário de funcionamento" });
    expect(link.getAttribute("href")).toBe(LINK_DO_EXPEDIENTE);
    expect(screen.queryByText(/Peça a quem administra/)).toBeNull();
  });

  it("papéis ainda carregando: nem link nem pedido (sem piscar o caminho errado)", async () => {
    pessoa.loading = true;
    await avisoSemHorario();
    // tempo para o caminho por papel carregar
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Peça a quem administra/)).toBeNull();
  });

  it("loja com horário cadastrado, fora dele: o aviso de sempre, sem o link", async () => {
    banco.lojas = [];
    banco.dias = [{ closed: false, opens_at: "09:00", closes_at: "18:00" }];
    render(
      <ConfirmarConflitoGoogle
        aberto
        acao="marcar"
        motivo="expediente"
        lojaId="loja-a"
        onCancelar={() => {}}
        onConfirmar={() => {}}
      />,
    );
    await waitFor(() => expect(banco.lojas).toEqual(["loja-a"]));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.getByText(/Esse horário está fora do expediente da loja\./)).toBeTruthy();
    expect(screen.queryByText(/ainda não tem horário de funcionamento/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each(["erro", "rejeita"] as const)(
    "mesma instância: reaberto com a leitura em %s, a mensagem de sem horário não fica",
    async (falha) => {
      banco.lojas = [];
      banco.falha = null;
      banco.dias = [{ closed: true, opens_at: null, closes_at: null }];
      const props = {
        acao: "marcar" as const,
        motivo: "expediente" as const,
        lojaId: "loja-a",
        onCancelar: () => {},
        onConfirmar: () => {},
      };
      const { rerender } = render(<ConfirmarConflitoGoogle aberto {...props} />);
      await screen.findByText(/ainda não tem horário de funcionamento/);
      rerender(<ConfirmarConflitoGoogle aberto={false} {...props} />);
      // a dona cadastra o horário em outra aba; a leitura da reabertura falha
      banco.falha = falha;
      rerender(<ConfirmarConflitoGoogle aberto {...props} />);
      await waitFor(() => expect(banco.lojas).toHaveLength(2));
      await new Promise((r) => setTimeout(r, 10));
      expect(screen.queryByText(/ainda não tem horário de funcionamento/)).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.getByText(/Esse horário está fora do expediente da loja\./)).toBeTruthy();
      banco.falha = null;
    },
  );

  it("mesma instância, loja A -> B -> A: cada abertura vale pela sua leitura", async () => {
    banco.lojas = [];
    banco.falha = null;
    banco.diasDaLoja = {
      "loja-a": [{ closed: true, opens_at: null, closes_at: null }],
      "loja-b": [{ closed: false, opens_at: "09:00", closes_at: "18:00" }],
    };
    const props = {
      acao: "mover" as const,
      motivo: "expediente" as const,
      onCancelar: () => {},
      onConfirmar: () => {},
    };
    const { rerender } = render(<ConfirmarConflitoGoogle aberto lojaId="loja-a" {...props} />);
    await screen.findByText(/ainda não tem horário de funcionamento/);
    rerender(<ConfirmarConflitoGoogle aberto lojaId="loja-b" {...props} />);
    await waitFor(() =>
      expect(screen.queryByText(/ainda não tem horário de funcionamento/)).toBeNull(),
    );
    // A cadastrou o horário nesse meio tempo: a volta para A lê de novo
    banco.diasDaLoja["loja-a"] = [{ closed: false, opens_at: "09:00", closes_at: "18:00" }];
    rerender(<ConfirmarConflitoGoogle aberto lojaId="loja-a" {...props} />);
    await waitFor(() => expect(banco.lojas).toEqual(["loja-a", "loja-b", "loja-a"]));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText(/ainda não tem horário de funcionamento/)).toBeNull();
    banco.diasDaLoja = {};
  });

  it("aviso do Google não lê o expediente", async () => {
    banco.lojas = [];
    banco.dias = [];
    render(
      <ConfirmarConflitoGoogle
        aberto
        acao="mover"
        motivo="google"
        lojaId="loja-a"
        onCancelar={() => {}}
        onConfirmar={() => {}}
      />,
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(banco.lojas).toEqual([]);
    expect(screen.queryByText(/ainda não tem horário de funcionamento/)).toBeNull();
  });

  it("temDiaAberto: só dia aberto com os dois horários", () => {
    expect(temDiaAberto([])).toBe(false);
    expect(temDiaAberto([{ closed: true, opens_at: "09:00", closes_at: "18:00" }])).toBe(false);
    expect(temDiaAberto([{ closed: false, opens_at: "09:00", closes_at: null }])).toBe(false);
    expect(temDiaAberto([{ closed: false, opens_at: "09:00", closes_at: "18:00" }])).toBe(true);
  });

  it("Voltar chama só o cancelar", () => {
    const onConfirmar = vi.fn();
    const onCancelar = vi.fn();
    render(<Tela onConfirmar={onConfirmar} onCancelar={onCancelar} />);
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(onCancelar).toHaveBeenCalledTimes(1);
    expect(onConfirmar).not.toHaveBeenCalled();
  });
});
