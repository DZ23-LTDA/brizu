import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// "Encaixar": na Lista do dia (equipe), no vão entre dois atendimentos. O profissional usa "Atender agora".
const { ListaDoDia } = await import("@/components/agenda/lista-do-dia");

// 09:00 às 10:00 e 11:00 às 12:00 em São Paulo
const marcado = (id: string, inicio: string, fim: string, profissional = "pro-a") => ({
  id,
  starts_at: `2031-11-10T${inicio}:00Z`,
  ends_at: `2031-11-10T${fim}:00Z`,
  status: "confirmed",
  checked_in_at: null,
  price: 50,
  notes: null,
  client_id: null,
  service_id: null,
  professional_id: profissional,
});
const dia = [marcado("a", "12:00", "13:00"), marcado("b", "14:00", "15:00")];

afterEach(cleanup);

describe("Lista do dia", () => {
  function lista(atendimentos: typeof dia, profissionalId: string | null) {
    const onEncaixar = vi.fn();
    render(
      <ListaDoDia
        atendimentos={atendimentos}
        profissionalId={profissionalId}
        fuso="America/Sao_Paulo"
        onAbrir={vi.fn()}
        onEncaixar={onEncaixar}
      />,
    );
    return onEncaixar;
  }

  it("no vão, entrega o profissional e a hora do estabelecimento", () => {
    const onEncaixar = lista(dia, "pro-a");
    fireEvent.click(screen.getByRole("button", { name: "Encaixar às 10:00" }));
    expect(onEncaixar).toHaveBeenCalledExactlyOnceWith("pro-a", "10:00");
  });

  it("horário cheio não promete encaixe", () => {
    lista([marcado("a", "12:00", "13:00"), marcado("b", "13:00", "14:00")], "pro-a");
    expect(screen.queryByRole("button", { name: /Encaixar/ })).toBeNull();
  });

  it("com vários profissionais na lista, o vão não é de ninguém", () => {
    lista([dia[0]!, marcado("b", "14:00", "15:00", "pro-b")], null);
    expect(screen.queryByRole("button", { name: /Encaixar/ })).toBeNull();
  });
});
