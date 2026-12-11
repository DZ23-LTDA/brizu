/**
 * A Sofia pausa na carência por COMPORTAMENTO (correção 11): o recurso
 * 'link_agendamento' (agendamento online) fica pausado na carência e a Sofia
 * não responde. Substitui a asserção de texto sobre sofia-barber.server.ts.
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
vi.mock("@/lib/ai/ai-router.server", () => ({
  getModelForTask: vi.fn(),
  getProviderChain: vi.fn(() => []),
}));

import { sofiaBarberReply } from "@/lib/sofia-barber.server";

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
  it("na carência (agendamento online pausado) a Sofia não responde", async () => {
    estado.liberado.link_agendamento = false;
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

  it("sem WhatsApp ou sem agenda no plano também não responde", async () => {
    for (const recurso of ["whatsapp", "agenda"]) {
      estado.liberado = { whatsapp: true, agenda: true, link_agendamento: true, [recurso]: false };
      expect((await sofiaBarberReply("loja-1", "conv-1")).skipped, recurso).toBe("plan_vitrine");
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
