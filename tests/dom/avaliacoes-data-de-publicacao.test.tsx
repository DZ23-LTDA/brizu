import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Página pública: as datas das avaliações são as de publicação no site (dia de Brasília), iguais
// para quem lê em qualquer lugar. Antes saíam no relógio do aparelho.

const linha = {
  id: "review-a",
  user_id: "cliente-a",
  author_name: "Cliente Teste",
  rating: 5,
  comment: "Ótimo",
  // 23:30 de 01, 03 e 05/12 em Brasília; em Tóquio já é o dia seguinte
  created_at: "2026-12-02T02:30:00Z",
  owner_reply: "Obrigado",
  owner_replied_at: "2026-12-04T02:30:00Z",
  customer_reply: "Até a próxima",
  customer_replied_at: "2026-12-06T02:30:00Z",
};

const aviso = {
  id: "aviso-a",
  review_id: "review-a",
  channel: "whatsapp",
  status: "sent",
  reason: null,
  recipient: null,
  created_at: "2026-12-04T02:30:00Z",
};

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@/lib/clientes/review-notifications.functions", () => ({ notifyReviewReply: vi.fn() }));
const estado = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => estado }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const lista = tabela === "review_notifications" ? [aviso] : [linha];
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        order: () => Promise.resolve({ data: lista, error: null }),
        maybeSingle: () =>
          Promise.resolve({
            data: tabela === "shops" ? { owner_id: "dona", timezone: "America/Manaus" } : null,
            error: null,
          }),
      };
      return consulta;
    },
  },
}));

import { ShopReviews } from "@/components/shop/shop-reviews";

const TZ_DO_PROCESSO = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Asia/Tokyo";
});
afterAll(() => {
  if (TZ_DO_PROCESSO === undefined) delete process.env.TZ;
  else process.env.TZ = TZ_DO_PROCESSO;
});
afterEach(() => {
  cleanup();
  estado.user = null;
});

describe("avaliações da loja: datas de publicação", () => {
  it("aparelho em Tóquio lê os mesmos dias de quem está em Brasília", async () => {
    // o relógio do processo é mesmo o de Tóquio, UTC+9 (senão o teste não provaria nada)
    expect(new Date(linha.created_at).getTimezoneOffset()).toBe(-540);
    render(<ShopReviews shopId="shop-a" />);
    expect(await screen.findByText("01/12/2026")).toBeTruthy();
    expect(screen.getByText(/03\/12\/2026/)).toBeTruthy();
    expect(screen.getByText(/05\/12\/2026/)).toBeTruthy();
  });

  it("o histórico de avisos, que só a equipe vê, sai na hora da loja (Manaus)", async () => {
    estado.user = { id: "dona" };
    render(<ShopReviews shopId="shop-a" />);
    fireEvent.click(await screen.findByRole("button", { name: "Ver notificações enviadas" }));
    expect(await screen.findByText("03/12/2026, 22:30")).toBeTruthy();
  });
});
