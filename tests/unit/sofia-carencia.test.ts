/**
 * A Sofia e o plano por COMPORTAMENTO (correção 11): sem WhatsApp no plano ela
 * fica calada; com WhatsApp, na carência (o 'link_agendamento' pausa) ou sem
 * agenda ela não conduz agendamento e responde a frase neutra uma vez (F26-5,
 * fatia B, em sofia-entrada-sem-agendamento.test.ts). Substitui a asserção de
 * texto sobre sofia-barber.server.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  liberado: {} as Record<string, boolean | "erro">,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  getModelForTask: vi.fn(),
  getProviderChain: vi.fn(() => []),
}));

import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";

beforeEach(() => {
  estado.liberado = { whatsapp: true, agenda: true, link_agendamento: true };
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id: "loja-1", name: "Studio X", ai_auto_reply_enabled: true }],
      shop_secrets: [],
      whatsapp_conversations: [],
    },
    {
      rpc: {
        rate_limit_check: () => [{ allowed: true, current_count: 1, retry_after: 0 }],
        brizu_recurso_liberado: (args) => {
          const v = estado.liberado[(args as { _feature: string })._feature];
          return v === "erro"
            ? { data: null, error: { message: "falhou" } }
            : { data: v, error: null };
        },
      },
    },
  );
});

describe("Sofia e o plano da loja", () => {
  it("sem WhatsApp no plano a Sofia fica calada (decisão de 2026-12-11)", async () => {
    estado.liberado.whatsapp = false;
    expect(await sofiaBarberReply("loja-1", "conv-1")).toEqual({
      ok: false,
      skipped: "plan_vitrine",
    });
    expect(estado.sb!.chamadasRpc.map((c) => (c.args as { _feature: string })._feature)).toEqual([
      "whatsapp",
      "agenda",
      "link_agendamento",
    ]);
  });

  it("com WhatsApp, na carência ou sem agenda, segue para a conversa (fatia B: frase neutra)", async () => {
    // conversa inexistente: passou da conferência do plano em vez de calar; a
    // frase neutra está em sofia-entrada-sem-agendamento.test.ts
    for (const recurso of ["link_agendamento", "agenda"]) {
      estado.liberado = { whatsapp: true, agenda: true, link_agendamento: true, [recurso]: false };
      expect((await sofiaBarberReply("loja-1", "conv-1")).skipped, recurso).toBe("conv_not_found");
    }
  });

  it("falha ao conferir o plano: não responde (falha fechada)", async () => {
    estado.liberado.link_agendamento = "erro";
    expect((await sofiaBarberReply("loja-1", "conv-1")).skipped).toBe("plan_check_failed");
  });

  it("plano liberado: segue para a conversa", async () => {
    // conversa inexistente: passou da conferência do plano
    expect((await sofiaBarberReply("loja-1", "conv-1")).skipped).toBe("conv_not_found");
  });
});
