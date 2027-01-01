// Server functions para controlar a Sofia Barber (auto-reply IA).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";
import { telefoneNacional } from "@/lib/comum/phone";

const ToggleInput = z.object({
  shop_id: z.string().uuid(),
  enabled: z.boolean(),
});

export async function assertShopOwner(
  supabase: TypedSupabase,
  shopId: string,
  userId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("is_shop_owner", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error) throw new Error("sofia_authorization_unavailable");
  if (data !== true) throw new Error("forbidden: shop owner or admin required");
}

export function assertAutoReplyPersistence(
  result: {
    data: { id?: string; ai_auto_reply_enabled?: boolean } | null;
    error: { message: string } | null;
  },
  shopId: string,
  expected: boolean,
): void {
  if (result.error) throw new Error("sofia_auto_reply_update_failed");
  if (!result.data || result.data.id !== shopId || result.data.ai_auto_reply_enabled !== expected) {
    throw new Error("sofia_auto_reply_persistence_unconfirmed");
  }
}

export const setShopAiAutoReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => ToggleInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    await assertShopOwner(supabase, data.shop_id, context.userId);
    const result = await supabase
      .from("shops")
      .update({ ai_auto_reply_enabled: data.enabled })
      .eq("id", data.shop_id)
      .select("id, ai_auto_reply_enabled")
      .maybeSingle();
    assertAutoReplyPersistence(result, data.shop_id, data.enabled);
    return { ok: true };
  });

const VoiceTestInput = z.object({
  shop_id: z.string().uuid(),
  phone: z.string().min(10).max(20),
  simulate_audio: z.boolean().default(false),
});

/** Testes de voz por loja e por hora: cada um envia WhatsApp e gasta IA e voz pagas. */
const LIMITE_DE_TESTES_DE_VOZ_POR_HORA = 10;
/** Marca da conversa criada pelo teste: só nela o teste escreve de novo. */
const MARCA_DE_TESTE = "teste_da_sofia";

const NUMERO_DE_CLIENTE =
  "Esse número já é de um cliente ou tem conversa no estabelecimento. Use outro número para o teste.";
const NAO_LEU_SERVICOS = "Não foi possível ler os serviços agora. Tente de novo.";
const NAO_CONFERIU = "Não foi possível conferir o número agora. Tente de novo.";

type Admin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;

/** O que o teste finge que o cliente disse: um serviço do próprio estabelecimento, se já houver algum. */
async function falaDoTeste(admin: Admin, shopId: string): Promise<string> {
  const { data, error } = await admin
    .from("services")
    .select("name")
    .eq("shop_id", shopId)
    .eq("active", true)
    .order("name")
    .limit(1);
  if (error) throw new Error(NAO_LEU_SERVICOS);
  return `Quero marcar ${data[0]?.name.trim() || "um horário"} amanhã às 15h`;
}

/** Alguém já escreveu de verdade: a mensagem recebida do WhatsApp tem external_id; a do teste, não. */
async function temMensagemReal(admin: Admin, conversas: string[]): Promise<boolean> {
  const { data, error } = await admin
    .from("whatsapp_messages")
    .select("id")
    .in("conversation_id", conversas)
    .eq("direction", "inbound")
    .not("external_id", "is", null)
    .limit(1);
  if (error) throw new Error(NAO_CONFERIU);
  return data.length > 0;
}

/**
 * A conversa em que o teste pode escrever. Ele grava uma mensagem fingida como recebida e faz a Sofia
 * responder: em conversa de verdade isso trocava o nome do contato, punha na boca do cliente o que ele não
 * disse e mandava a resposta para ele (R64, V21). Só serve número sem conversa e sem ficha na loja, ou a
 * conversa que o próprio teste criou, enquanto ninguém escreveu nela de verdade (a Sofia pode ter aberto uma
 * ficha no teste anterior, e isso não a invalida). A conversa nova é inserida, nunca sobrescrita: se um cliente
 * escrever durante a conferência, a chave (loja, telefone) recusa o teste.
 */
async function conversaDoTeste(
  admin: Admin,
  shopId: string,
  phone: string,
  fala: string,
): Promise<string> {
  const nacional = telefoneNacional(phone);
  const formas = [...new Set([phone, ...(nacional ? [nacional, `55${nacional}`] : [])])];
  const { data: conversas, error } = await admin
    .from("whatsapp_conversations")
    .select("id, tags")
    .eq("shop_id", shopId)
    .in("phone", formas);
  if (error) throw new Error(NAO_CONFERIU);
  if (conversas.some((c) => !c.tags?.includes(MARCA_DE_TESTE))) throw new Error(NUMERO_DE_CLIENTE);
  const doTeste = conversas[0];
  if (doTeste) {
    const ids = conversas.map((c) => c.id);
    if (await temMensagemReal(admin, ids)) throw new Error(NUMERO_DE_CLIENTE);
    return doTeste.id;
  }
  const { fichaPeloWhatsApp } = await import("@/lib/atendimento/ficha-pelo-whatsapp.server");
  const achada = await fichaPeloWhatsApp(shopId, phone);
  if (achada.erro) throw new Error(NAO_CONFERIU);
  if (achada.ficha || achada.ambiguo) throw new Error(NUMERO_DE_CLIENTE);
  const { data: nova, error: erroDaNova } = await admin
    .from("whatsapp_conversations")
    .insert({
      shop_id: shopId,
      phone,
      contact_name: "Teste Sofia",
      tags: [MARCA_DE_TESTE],
      last_message_preview: fala,
      last_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (erroDaNova?.code === "23505") throw new Error(NUMERO_DE_CLIENTE);
  if (erroDaNova) throw new Error(erroDaNova.message);
  return nova.id;
}

export const sendSofiaWhatsAppVoiceTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => VoiceTestInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // só a dona, como a tela (Configurações é OWNER_ONLY), antes de qualquer efeito: o
    // teste grava com a chave de serviço e a Sofia responde pelo WhatsApp a um número livre
    const { exigirDonaDaLoja } = await import("@/lib/loja/dona-da-loja.server");
    await exigirDonaDaLoja(supabase, userId, data.shop_id);

    const phone = data.phone.replace(/\D/g, "");
    if (phone.length < 10) throw new Error("Número de WhatsApp inválido");

    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(
      `sofia:teste-de-voz:loja:${data.shop_id}`,
      LIMITE_DE_TESTES_DE_VOZ_POR_HORA,
      3600,
    );
    if (!limite.allowed) throw new Error("Limite de testes por hora atingido. Tente mais tarde.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const dito = await falaDoTeste(supabaseAdmin, data.shop_id);
    const conversa = await conversaDoTeste(supabaseAdmin, data.shop_id, phone, dito);

    const body = `${data.simulate_audio ? "🎙️ " : ""}${dito}`;
    const fala = crypto.randomUUID();
    const { falaFingida, vigiarTesteDeVoz } = await import("./teste-de-voz.server");
    const { error: erroDaMensagem } = await supabaseAdmin.from("whatsapp_messages").insert({
      ...falaFingida(fala, body),
      conversation_id: conversa,
      shop_id: data.shop_id,
      direction: "inbound",
      media_type: data.simulate_audio ? "audio" : null,
      status: "delivered",
    });
    if (erroDaMensagem) throw new Error(erroDaMensagem.message);

    // um cliente pode escrever a qualquer momento daqui em diante: a vigia confere antes de chamar a Sofia, antes
    // de cada ação dela na agenda e colado a cada envio
    const vigia = vigiarTesteDeVoz(supabaseAdmin, conversa, fala);
    const pararSeAlguemEscreveu = () => {
      const motivo = vigia.motivoDaParada();
      if (motivo) throw new Error(motivo);
    };
    await vigia.livre();
    pararSeAlguemEscreveu();
    const { sofiaBarberReply } = await import("./sofia-barber.server");
    const resposta = await sofiaBarberReply(
      data.shop_id,
      conversa,
      fala,
      vigia.noPrazo,
      undefined,
      undefined,
      vigia.reservarEnvio,
    );
    pararSeAlguemEscreveu();
    return resposta;
  });
