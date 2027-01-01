import {
  extractBody,
  extractPhone,
  telefoneDoContato,
  type EvolutionMessageContent,
} from "@/lib/atendimento/evolution-message-parse";
import { logger } from "@/lib/infra/logger";
import { createServerFn } from "@tanstack/react-start";
import { mensagemParaONavegador } from "@/lib/infra/erro-para-o-navegador";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireConfirmacao } from "@/lib/conta/confirmacao";

const ShopSchema = z
  .object({
    shopId: z.string().uuid(),
  })
  .strict();

type EvolutionQr = {
  base64?: string;
  code?: string;
  pairingCode?: string;
  count?: number;
  qrcode?: EvolutionQr;
};

const isPermissionError = (message: string) => /401|403|unauthorized|forbidden/i.test(message);

/**
 * SECURITY: confirm the caller is a member (status) or owner (connect/logout)
 * of the explicit shop and prevents an instance from being claimed across
 * tenants. Without this gate any authenticated user could DoS or hijack a
 * shop's WhatsApp by guessing its instance name.
 */
export async function resolveEvolutionShopAccess(
  userId: string,
  shopId: string,
  requireOwner: boolean,
  requireInstance = false,
): Promise<
  | { ok: true; shopId: string; instanceName: string | null }
  | { ok: false; error: "forbidden" | "no_instance" }
> {
  // O nome da conexão sozinho não autoriza nada (instancia-da-loja.server.ts).
  // Resolve it with service role only after the caller supplied an explicit
  // shop, then enforce membership/ownership. Provider mutations only use the
  // persisted binding returned here; the browser never chooses an instance.
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // Mutação (conectar, QR, desconectar, sincronizar): só a dona principal.
  // Leitura do status: a gestão da loja (dono, admin, gerente); a recepção e o
  // profissional, que não têm a tela /admin/whatsapp, ficam de fora.
  const rpc = requireOwner ? "is_shop_primary_owner" : "is_shop_manager";
  const { data: allowed, error: accessError } = await supabaseAdmin.rpc(rpc, {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (accessError || allowed !== true) return { ok: false, error: "forbidden" };

  const { data: shop, error: shopError } = await supabaseAdmin
    .from("shops")
    .select("id, whatsapp_instance_name")
    .eq("id", shopId)
    .maybeSingle();
  if (shopError || !shop) return { ok: false, error: "forbidden" };

  const { instanciaDaLoja } = await import("./instancia-da-loja.server");
  const instanceName = instanciaDaLoja(shopId, shop.whatsapp_instance_name);
  if (requireInstance && !instanceName) return { ok: false, error: "no_instance" };
  return { ok: true, shopId, instanceName };
}

export const evolutionStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, false);
    if (!access.ok) return { ok: false as const, error: access.error };
    try {
      const { getEvolutionStatus } = await import("@/lib/atendimento/whatsapp.server");
      const status = await getEvolutionStatus(data.shopId);
      return { ok: true as const, status };
    } catch (e) {
      return { ok: false as const, error: mensagemParaONavegador(e) };
    }
  });

/** Garante que a loja vinculada tenha um segredo de webhook persistido.
 * Nunca devolve ausência: o RPC serializa o get-or-create no banco. `shopId`
 * permite preparar o webhook antes do CAS que publica uma instância nova. */
export async function ensureShopWebhookSecret(instance: string, shopId?: string): Promise<string> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let shopQuery = supabaseAdmin.from("shops").select("id, whatsapp_instance_name");
  shopQuery = shopId
    ? shopQuery.eq("id", shopId)
    : shopQuery.eq("whatsapp_instance_name", instance);
  const { data: shop, error: shopError } = await shopQuery.maybeSingle();
  if (shopError) throw new Error("evolution_webhook_shop_lookup_failed");
  if (!shop) throw new Error("evolution_webhook_shop_not_found");
  const resolved = shop as { id: string; whatsapp_instance_name?: string | null };
  const { instanciaDaLoja } = await import("./instancia-da-loja.server");
  const vinculada = instanciaDaLoja(resolved.id, resolved.whatsapp_instance_name);
  if (!instanciaDaLoja(resolved.id, instance) || (vinculada && vinculada !== instance)) {
    throw new Error("evolution_webhook_instance_mismatch");
  }

  const { data: secret, error: secretError } = await supabaseAdmin.rpc(
    "get_or_create_evolution_webhook_secret",
    { _shop_id: resolved.id },
  );
  if (secretError) {
    if ((secretError as { code?: string }).code === "P0002") {
      throw new Error("evolution_webhook_shop_not_found");
    }
    throw new Error("evolution_webhook_secret_persist_failed");
  }
  const persistedSecret = secret as unknown;
  if (typeof persistedSecret !== "string" || persistedSecret.length < 16) {
    throw new Error("evolution_webhook_secret_persist_failed");
  }
  return persistedSecret;
}

/**
 * Regrava o webhook de uma instância JÁ existente com a URL atual e o segredo da
 * loja. Com `forcar` (o que reconectar, Status e sincronizar usam), regrava
 * sempre: o segredo gravado no provedor não é legível, então só regravando um
 * segredo trocado volta a valer. Sem `forcar`, só regrava se estiver desligado,
 * ilegível ou com outro endereço. Não mexe na conexão (sem QR, sem logout).
 * Quem chama precisa ter o lease da operação (ver conferirWebhookEvolution).
 */
export async function garantirWebhookDaInstancia(
  instance: string,
  shopId: string,
  opcoes: { forcar?: boolean; timeoutMs?: number } = {},
): Promise<"ok" | "regravado"> {
  const evolution = await import("./evolution.server");
  const url = evolution.buildWebhookUrl(instance);
  if (!opcoes.forcar) {
    try {
      const atual = (await evolution.findWebhook(instance)) as {
        enabled?: boolean;
        url?: string;
        events?: string[];
      };
      // assinatura antiga (sem o aviso de mensagem apagada) também se regrava
      const completo = atual?.events?.includes("MESSAGES_DELETE");
      if (atual?.enabled && atual.url === url && completo) return "ok";
    } catch {
      // sem leitura do webhook: regrava
    }
  }
  const secret = await ensureShopWebhookSecret(instance, shopId);
  await evolution.setWebhook(
    instance,
    url,
    { Authorization: `Bearer ${secret}` },
    opcoes.timeoutMs ?? evolution.EVOLUTION_MUTATION_TIMEOUT_MS,
  );
  return "regravado";
}

/** Texto para a tela de cada categoria de falha (nunca a mensagem bruta). */
const ERRO_CONFERIR_WEBHOOK: Record<string, string> = {
  forbidden: "Só a dona principal do estabelecimento pode atualizar o webhook do WhatsApp.",
  no_instance: "Este estabelecimento ainda não tem WhatsApp vinculado.",
  sem_instancia: "Este estabelecimento ainda não tem WhatsApp vinculado.",
  operacao_em_andamento:
    "Outra operação do WhatsApp está em andamento. Tente de novo em instantes.",
  vinculo_mudou: "O WhatsApp deste estabelecimento mudou enquanto conferíamos. Atualize a página.",
  base_invalida:
    "EVOLUTION_WEBHOOK_BASE_URL inválida no servidor: use só http(s)://host[:porta], sem caminho nem credencial (http só para host local ou da rede Docker).",
};
const ERRO_CONFERIR_WEBHOOK_PADRAO =
  "Não foi possível atualizar o webhook do WhatsApp. Tente de novo em instantes.";

export const evolutionConferirWebhook = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, true, true);
    if (!access.ok) {
      return {
        ok: false as const,
        error: ERRO_CONFERIR_WEBHOOK[access.error] ?? ERRO_CONFERIR_WEBHOOK_PADRAO,
      };
    }
    let categoria: string;
    try {
      const hub = await import("@/lib/atendimento/whatsapp.server");
      const r = await hub.conferirWebhookEvolution(data.shopId);
      if (r.ok) return { ok: true as const, situacao: r.situacao };
      categoria = r.categoria;
    } catch (e) {
      const hub = await import("@/lib/atendimento/whatsapp.server");
      categoria = hub.categoriaFalhaWebhook(e);
    }
    // só a categoria vai ao log: o pedido leva o segredo do webhook
    logger.warn("[evolution] conferir webhook falhou", { shopId: data.shopId, categoria });
    return {
      ok: false as const,
      error: ERRO_CONFERIR_WEBHOOK[categoria] ?? ERRO_CONFERIR_WEBHOOK_PADRAO,
    };
  });

export const evolutionConnect = createServerFn({ method: "POST" })
  .middleware([requireConfirmacao])
  .validator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    // Único fluxo permitido sem vínculo: o nome é derivado no servidor pelo hub.
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, true);
    if (!access.ok) return { ok: false as const, error: access.error };
    const { exigirPlanoEmDia } = await import("@/lib/loja/plano-em-dia.server");
    await exigirPlanoEmDia(data.shopId);
    // sem URL e chave da Evolution no servidor, nem tenta criar (nada a desfazer)
    const { evolutionConfigurada, EVOLUTION_NAO_CONFIGURADA } = await import("./evolution.server");
    if (!evolutionConfigurada()) return { ok: false as const, error: EVOLUTION_NAO_CONFIGURADA };
    try {
      const hub = await import("@/lib/atendimento/whatsapp.server");
      let status = await hub.createEvolutionInstance(data.shopId, context.userId);
      if (status.state !== "CONNECTED" && !status.qrCode) {
        status = await hub.refreshEvolutionQr(data.shopId, context.userId);
      }
      const qr: EvolutionQr = status.qrCode ? { base64: status.qrCode } : {};
      return {
        ok: true as const,
        instanceName: status.instanceName,
        state: status.state,
        qr,
        webhookAviso: status.webhookAviso ?? null,
      };
    } catch (e) {
      const message = (e as Error).message ?? "";
      // nunca o texto bruto: o erro do provedor pode ecoar o pedido do webhook,
      // que leva o segredo da loja. Tela e log recebem só a categoria.
      const { categoriaFalhaWebhook } = await import("@/lib/atendimento/whatsapp.server");
      const categoria = isPermissionError(message) ? "sem_permissao" : categoriaFalhaWebhook(e);
      logger.warn("[evolution] conectar falhou", { shopId: data.shopId, categoria });
      return {
        ok: false as const,
        error: ERRO_CONECTAR[categoria] ?? ERRO_CONECTAR_PADRAO,
      };
    }
  });

/** Texto para a tela de cada categoria de falha ao conectar (nunca a mensagem bruta). */
const ERRO_CONECTAR: Record<string, string> = {
  sem_permissao:
    "A chave Evolution atual não tem permissão para preparar a instância deste estabelecimento.",
  operacao_em_andamento:
    "Outra operação do WhatsApp está em andamento. Tente de novo em instantes.",
  vinculo_mudou: "O WhatsApp deste estabelecimento mudou enquanto conectávamos. Atualize a página.",
  base_invalida:
    "EVOLUTION_WEBHOOK_BASE_URL inválida no servidor: use só http(s)://host[:porta], sem caminho nem credencial (http só para host local ou da rede Docker).",
};
const ERRO_CONECTAR_PADRAO =
  "Não foi possível conectar o WhatsApp agora. Tente de novo em instantes.";

export const evolutionLogout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => ShopSchema.parse(d))
  .handler(async ({ data, context }) => {
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, true, true);
    if (!access.ok) return { ok: false as const, error: access.error };
    try {
      const { disconnectEvolution } = await import("@/lib/atendimento/whatsapp.server");
      const status = await disconnectEvolution(data.shopId, context.userId);
      return { ok: true as const, status };
    } catch (e) {
      return { ok: false as const, error: mensagemParaONavegador(e) };
    }
  });

type EvoContact = {
  id?: string;
  remoteJid?: string;
  remoteJidAlt?: string;
  pushName?: string;
  profilePicUrl?: string;
};
type EvoMessageRow = {
  key?: { id?: string; remoteJid?: string; remoteJidAlt?: string; fromMe?: boolean };
  pushName?: string;
  messageTimestamp?: number | string;
  message?: Record<string, unknown>;
  status?: string;
};

/**
 * Sincronização retroativa: busca contatos+mensagens da Evolution e popula a inbox.
 * Idempotente (upsert por shop_id+phone e shop_id+external_id).
 */
/** Sincronização: loja + página de onde continuar (a tela pede "mais antigas"). */
const SyncSchema = z
  .object({
    shopId: z.string().uuid(),
    desdePagina: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();

/** Páginas lidas por chamada e orçamento de tempo (o Worker tem limite). */
const SYNC_MAX_PAGINAS = 10;
const SYNC_PRAZO_MS = 20_000;
// sem pelo menos isto de orçamento, nem tenta buscar a página (retoma depois)
const SYNC_MINIMO_PAGINA_MS = 2_000;

/**
 * Lê uma página da Evolution: registros e, quando a API informa, o total de
 * páginas. Só formas conhecidas valem; qualquer outra resposta (null, {}, texto)
 * é ERRO da página — nunca "fim do histórico".
 */
function lerPaginaDeMensagens(raw: unknown): {
  registros: EvoMessageRow[];
  totalPaginas: number | null;
} {
  // total só vale como inteiro >= 1; 0, negativo ou fração = desconhecido
  const total = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null);
  if (Array.isArray(raw)) return { registros: raw as EvoMessageRow[], totalPaginas: null };
  if (raw && typeof raw === "object") {
    const r = raw as { records?: unknown; pages?: unknown; messages?: unknown };
    if (Array.isArray(r.records))
      return { registros: r.records as EvoMessageRow[], totalPaginas: total(r.pages) };
    if (Array.isArray(r.messages))
      return { registros: r.messages as EvoMessageRow[], totalPaginas: null };
    const m = r.messages as { records?: unknown; pages?: unknown } | null | undefined;
    if (m && typeof m === "object" && Array.isArray(m.records))
      return { registros: m.records as EvoMessageRow[], totalPaginas: total(m.pages) };
  }
  throw new Error("messages_provider_resposta_invalida");
}

/** Página que a API diz ter devolvido (Evolution v2: messages.currentPage), quando informa. */
function paginaAtualDe(raw: unknown): number | null {
  const r = raw as { currentPage?: unknown; messages?: { currentPage?: unknown } } | null;
  const v = r?.currentPage ?? (Array.isArray(r?.messages) ? undefined : r?.messages?.currentPage);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export const evolutionSyncHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => SyncSchema.parse(d))
  .handler(async ({ data, context }) => {
    // orçamento de tempo do pedido inteiro (contatos + páginas de mensagens)
    const inicioPedido = Date.now();
    const access = await resolveEvolutionShopAccess(context.userId, data.shopId, true, true);
    if (!access.ok) return { ok: false as const, error: "Sem acesso a este estabelecimento." };
    const instanceName = access.instanceName!;

    const { findContacts, findMessages, buildWebhookUrl, findWebhook, MENSAGENS_POR_PAGINA } =
      await import("./evolution.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const syncErrors: string[] = [];

    // continuação (desdePagina): os contatos já foram importados na 1ª chamada e
    // são pulados; o webhook é conferido SEMPRE (rápido, 5 s) — se a 1ª chamada
    // falhou ao configurá-lo, a continuação tenta de novo e avisa
    const continuacao = data.desdePagina !== undefined;
    let webhookOk = false;
    if (continuacao) {
      // a credencial não é legível pela API: na 1ª chamada o webhook é sempre
      // regravado com o segredo atual; na continuação basta estar ativo e no endereço certo
      try {
        const w = (await findWebhook(instanceName)) as { enabled?: boolean; url?: string };
        webhookOk = !!w?.enabled && w.url === buildWebhookUrl(instanceName);
      } catch {
        webhookOk = false;
      }
    }
    if (!webhookOk) {
      // regravar só sob o lease da operação (a mesma regra do botão Status):
      // com delete/logout em curso ou vínculo trocado, nada é escrito no provedor.
      // Tempo-limite curto: a configuração do webhook não come o orçamento das mensagens
      const hub = await import("@/lib/atendimento/whatsapp.server");
      let categoria: string;
      try {
        const r = await hub.conferirWebhookEvolution(data.shopId, { timeoutMs: 5_000 });
        webhookOk = r.ok;
        categoria = r.ok ? "" : r.categoria;
      } catch (e) {
        categoria = hub.categoriaFalhaWebhook(e);
      }
      if (!webhookOk) {
        // só a categoria: o erro do provedor pode ecoar o segredo do webhook
        logger.warn("[syncHistory] webhook não regravado", { shopId: data.shopId, categoria });
        syncErrors.push("webhook");
      }
    }

    let contactsUpserted = 0;
    try {
      if (continuacao) throw new Error("pular");
      const raw = await findContacts(instanceName);
      const list: EvoContact[] = Array.isArray(raw)
        ? (raw as EvoContact[])
        : ((raw as { records?: EvoContact[] })?.records ?? []);
      // De-dupe por phone e batch upsert
      const byPhone = new Map<
        string,
        { shop_id: string; phone: string; contact_name: string | null }
      >();
      for (const c of list) {
        // contato @lid: telefone em remoteJidAlt ou id (mesma regra das mensagens)
        const phone = telefoneDoContato(c);
        if (!phone) continue;
        byPhone.set(phone, { shop_id: data.shopId, phone, contact_name: c.pushName ?? null });
      }
      const rows = Array.from(byPhone.values());
      for (let i = 0; i < rows.length; i += 500) {
        // contatos não podem comer o orçamento das mensagens: metade, no máximo
        if (Date.now() - inicioPedido > SYNC_PRAZO_MS / 2) {
          logger.warn("[syncHistory] contatos cortados pelo prazo", { shopId: data.shopId });
          break;
        }
        const chunk = rows.slice(i, i + 500);
        const { error, count } = await supabaseAdmin
          .from("whatsapp_conversations")
          .upsert(chunk, { onConflict: "shop_id,phone", ignoreDuplicates: false, count: "exact" });
        if (error) {
          logger.error("[syncHistory] batch upsert contatos:", error.message);
          syncErrors.push("contacts_persistence");
        } else contactsUpserted += count ?? chunk.length;
      }
    } catch (e) {
      if (!continuacao) {
        logger.error("[syncHistory] findContacts:", (e as Error).message);
        syncErrors.push("contacts_provider");
      }
    }

    let messagesInserted = 0;
    // página de onde continuar (null = histórico inteiro lido)
    // ponto de retomada: até alguma página terminar, é a própria página pedida
    // (falha antes do laço também devolve de onde continuar, nunca "nada")
    let proximaPagina: number | null = data.desdePagina ?? 1;
    // a Evolution devolveu a mesma página para "page" diferente
    let paginacaoIgnorada = false;
    // Contagens estruturadas da importação de mensagens (a tela mostra a parcialidade)
    const importacao = {
      processadas: 0,
      semTelefone: 0,
      semConversa: 0,
      semId: 0,
    };
    try {
      // Pré-carrega todas as conversas dessa shop (phone -> id) — evita N round-trips
      const convByPhone = new Map<string, string>();
      const { data: existingConvs, error: erroConversas } = await supabaseAdmin
        .from("whatsapp_conversations")
        .select("id, phone")
        .eq("shop_id", data.shopId);
      // Sem as conversas não há onde gravar: toda mensagem cairia em "sem conversa"
      // e a sincronização pareceria concluída com zero mensagens.
      if (erroConversas) throw new Error(`conversations_read: ${erroConversas.message}`);
      for (const c of (existingConvs ?? []) as Array<{ id: string; phone: string }>) {
        convByPhone.set(c.phone, c.id);
      }

      // Lê página a página (a Evolution pagina por page/offset), grava cada página
      // e para no fim do histórico, no teto de páginas ou no orçamento de tempo;
      // sobrando páginas, devolve de onde continuar (a tela oferece "mais antigas").
      // Limite aceito (registrado no plano): a retomada é por número de página,
      // sem cursor estável; se mensagens forem APAGADAS do armazenamento do
      // provedor entre duas chamadas, a fronteira pode deslocar (hipótese: a
      // Evolution guarda a mensagem apagada como registro — conferir na instância).
      let pagina = data.desdePagina ?? 1;
      const retomarDe = (p: number) => p;
      // até a página terminar, ela mesma é o ponto de retomada (erro no meio = recomeça dela)
      proximaPagina = retomarDe(pagina);
      let duracaoUltimaPagina = 0;
      let falhouGravar = false;
      // Ordem da API: mais recentes primeiro. Mensagem nova durante a leitura entra
      // no TOPO e empurra as páginas seguintes uma posição — no pior caso uma
      // mensagem é relida (o upsert deduplica), nunca pulada.
      const assinaturasVistas = new Set<string>();
      for (let n = 0; n < SYNC_MAX_PAGINAS; n++) {
        // orçamento desde o início do pedido (contatos inclusos). Sempre tenta ao
        // menos a 1ª página se sobrar o mínimo; as seguintes só se couber o tempo
        // que a anterior levou. O tempo-limite da busca nunca passa do que resta.
        const restante = SYNC_PRAZO_MS - (Date.now() - inicioPedido);
        if (restante < SYNC_MINIMO_PAGINA_MS || (n > 0 && restante < duracaoUltimaPagina)) {
          proximaPagina = retomarDe(pagina);
          break;
        }
        const inicioPagina = Date.now();
        const raw = await findMessages(instanceName, pagina, Math.min(18_000, restante));
        const { registros, totalPaginas } = lerPaginaDeMensagens(raw);
        // a mesma página de novo = a API ignorou "page": para em vez de girar em
        // falso (e avisa que pode haver mais histórico que não dá para ler)
        const assinatura = `${registros.length}:${registros
          .map((r) => `${r.key?.id ?? ""}@${String(r.messageTimestamp ?? "")}`)
          .join(",")}`;
        // a API diz ter devolvido outra página: as mensagens são válidas (grava),
        // mas a paginação não é confiável — para depois desta. Vem antes da
        // checagem de repetição: página divergente é sempre gravada uma vez.
        // contrato: páginas a partir de 1 (Evolution v2). currentPage diferente da
        // pedida = paginação não confiável (inclusive provedor que numera de 0)
        const paginaDevolvida = paginaAtualDe(raw);
        const paginaNaoConfere = paginaDevolvida !== null && paginaDevolvida !== pagina;
        // mesma página de novo: já foi gravada, para sem regravar
        if (!paginaNaoConfere && registros.length > 0 && assinaturasVistas.has(assinatura)) {
          paginacaoIgnorada = true;
          proximaPagina = null;
          break;
        }
        assinaturasVistas.add(assinatura);
        type MsgRow = {
          conversation_id: string;
          shop_id: string;
          direction: string;
          body: string | null;
          media_type: string | null;
          media_url: string | null;
          external_id: string;
          status: string;
          created_at?: string;
        };
        // conversa que ainda não existe (contatos cortados pelo prazo, contato novo,
        // continuação que pula a fase de contatos): criada aqui, para nenhuma
        // mensagem válida se perder por falta de conversa
        const telefonesSemConversa = new Set<string>();
        for (const m of registros) {
          if (!m.key?.id) continue;
          const phone = extractPhone(m.key);
          if (phone && !convByPhone.has(phone)) telefonesSemConversa.add(phone);
        }
        if (telefonesSemConversa.size > 0) {
          const telefones = [...telefonesSemConversa];
          const { error: erroNovas } = await supabaseAdmin.from("whatsapp_conversations").upsert(
            telefones.map((phone) => ({ shop_id: data.shopId, phone, contact_name: null })),
            { onConflict: "shop_id,phone", ignoreDuplicates: true },
          );
          const consulta = erroNovas
            ? { data: null, error: erroNovas }
            : await supabaseAdmin
                .from("whatsapp_conversations")
                .select("id, phone")
                .eq("shop_id", data.shopId)
                .in("phone", telefones);
          if (consulta.error) {
            logger.error("[syncHistory] criar conversas:", consulta.error.message);
            syncErrors.push("messages_persistence");
            proximaPagina = retomarDe(pagina);
            break;
          }
          for (const c of (consulta.data ?? []) as Array<{ id: string; phone: string }>) {
            convByPhone.set(c.phone, c.id);
          }
        }
        const rows: MsgRow[] = [];
        let semTelefone = 0;
        let semConversa = 0;
        let semId = 0;
        for (const m of registros) {
          // Cada mensagem descartada cai em UMA causa, na ordem: sem id (não dá
          // para gravar sem duplicar), sem telefone (grupo, broadcast, @lid sem
          // alternativo), sem conversa.
          const externalId = m.key?.id ?? null;
          if (!externalId) {
            semId += 1;
            continue;
          }
          const phone = extractPhone(m.key);
          if (!phone) {
            semTelefone += 1;
            continue;
          }
          const convId = convByPhone.get(phone);
          if (!convId) {
            semConversa += 1;
            continue;
          }
          const { body, media_type, media_url } = extractBody(
            m.message as EvolutionMessageContent | undefined,
          );
          const direction = m.key?.fromMe ? "outbound" : "inbound";
          const tsRaw = m.messageTimestamp;
          const createdAt =
            typeof tsRaw === "number"
              ? new Date(tsRaw * 1000).toISOString()
              : typeof tsRaw === "string" && tsRaw
                ? new Date(Number(tsRaw) * 1000).toISOString()
                : undefined;
          rows.push({
            conversation_id: convId,
            shop_id: data.shopId,
            direction,
            body,
            media_type,
            media_url,
            external_id: externalId,
            status: direction === "outbound" ? "sent" : "delivered",
            ...(createdAt ? { created_at: createdAt } : {}),
          });
        }
        importacao.semTelefone += semTelefone;
        importacao.semConversa += semConversa;
        importacao.semId += semId;
        if (semTelefone > 0 || semConversa > 0 || semId > 0) {
          logger.warn("[syncHistory] mensagens não importadas", {
            shopId: data.shopId,
            semTelefone,
            semConversa,
            semId,
          });
        }
        // Batch upsert em chunks de 200; o prazo também vale aqui (página enorme
        // de um provedor que ignora o limite não pode estourar o pedido)
        let semTempo = false;
        for (let i = 0; i < rows.length; i += 200) {
          if (Date.now() - inicioPedido > SYNC_PRAZO_MS) {
            semTempo = true;
            break;
          }
          const chunk = rows.slice(i, i + 200);
          const { error, count } = await supabaseAdmin.from("whatsapp_messages").upsert(chunk, {
            onConflict: "shop_id,external_id",
            ignoreDuplicates: true,
            count: "exact",
          });
          if (error) {
            logger.error("[syncHistory] batch upsert msgs:", error.message);
            syncErrors.push("messages_persistence");
            falhouGravar = true;
            break;
          }
          messagesInserted += count ?? chunk.length;
        }
        // falhou ao gravar: a continuação recomeça desta MESMA página (o upsert é
        // idempotente, então regravar o que já entrou é seguro)
        // sem tempo no meio da gravação: retoma desta mesma página (idempotente)
        if (falhouGravar || semTempo) {
          proximaPagina = retomarDe(pagina);
          break;
        }
        importacao.processadas += registros.length;
        if (paginaNaoConfere) {
          paginacaoIgnorada = true;
          proximaPagina = null;
          break;
        }
        // fim do histórico. Com total conhecido: só na última página (página vazia
        // no meio não encerra). Sem total: página menor que o limite, ou maior
        // (a API ignorou o limite e mandou tudo); página cheia pode ter mais.
        const fim =
          totalPaginas !== null
            ? pagina >= totalPaginas
            : registros.length !== MENSAGENS_POR_PAGINA;
        if (fim) {
          proximaPagina = null;
          break;
        }
        duracaoUltimaPagina = Date.now() - inicioPagina;
        pagina += 1;
        proximaPagina = pagina;
      }
    } catch (e) {
      logger.error("[syncHistory] findMessages:", (e as Error).message);
      syncErrors.push(
        (e as Error).message.startsWith("conversations_read")
          ? "conversations_read"
          : "messages_provider",
      );
    }

    if (syncErrors.length > 0) {
      return {
        ok: false as const,
        error: `Sincronização parcial (${Array.from(new Set(syncErrors)).join(", ")}).`,
        webhookOk,
        contactsUpserted,
        messagesInserted,
        importacao,
        // mesmo com erro, de onde continuar (a página que falhou ou a próxima)
        proximaPagina,
      };
    }

    return {
      ok: true as const,
      webhookOk,
      contactsUpserted,
      messagesInserted,
      importacao,
      proximaPagina,
      paginacaoIgnorada,
      // parcial: há páginas mais antigas por ler, a API não paginou, ou alguma
      // mensagem não entrou (sem telefone, sem conversa ou sem id)
      parcial:
        proximaPagina !== null ||
        paginacaoIgnorada ||
        importacao.semTelefone + importacao.semConversa + importacao.semId > 0,
    };
  });
