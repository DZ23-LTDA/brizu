/**
 * Pedir para apagar ou corrigir os dados sem ter conta, pela página /lgpd (migrações 20261124003392 e 20261124003567).
 *
 * O celular é provado por um código do WhatsApp. A resposta é a mesma com ou sem cadastro, e sai em tempos fixos: nem o
 * texto nem o relógio dizem se a pessoa é cliente. A função do banco também não conta nada ao servidor.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { getClientIp } from "@/lib/infra/rate-limit.server";
import { logger } from "@/lib/infra/logger";
import { oQueSePede } from "@/lib/lgpd/correcao";
import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";

const envio = z
  .object({ phone: z.string().min(8).max(20), turnstileToken: z.string().max(2048).optional() })
  .strict();
const confirmacao = z
  .object({
    slug: z.string().regex(FORMATO_DO_SLUG),
    phone: z.string().min(8).max(20),
    code: z.string().regex(/^\d{6}$/),
    pedido: oQueSePede,
  })
  .strict();

/**
 * A resposta sai no próximo múltiplo deste tempo, contado do começo da gravação: a parte que muda com o cadastro leva
 * milissegundos, e só um banco travado por mais de 2 s chegaria ao múltiplo seguinte.
 */
const PASSO_MS = 2000;

type Envio = { ok: true } | { ok: false; motivo: "telefone" | "limite" | "robo" | "falha" };
type Confirmacao = { ok: true } | { ok: false; motivo: "codigo" | "limite" | "falha" };

export const enviarCodigoDeExclusao = createServerFn({ method: "POST" })
  .validator((d: unknown) => envio.parse(d))
  .handler(async ({ data }): Promise<Envio> => {
    const phone = paraEnvioWhatsApp(data.phone);
    if (!phone) return { ok: false, motivo: "telefone" };
    const { enviarCodigo } = await import("@/lib/conta/codigo-de-exclusao.server");
    const r = await enviarCodigo(phone, data.turnstileToken, getClientIp(getRequest()));
    if (r.ok) return { ok: true };
    return {
      ok: false,
      motivo: r.motivo === "limite" || r.motivo === "robo" ? r.motivo : "falha",
    };
  });

export const pedirExclusaoPeloTelefone = createServerFn({ method: "POST" })
  .validator((d: unknown) => confirmacao.parse(d))
  .handler(async ({ data }): Promise<Confirmacao> => {
    const phone = paraEnvioWhatsApp(data.phone);
    if (!phone) return { ok: false, motivo: "codigo" };
    const { conferirCodigo } = await import("@/lib/conta/codigo-de-exclusao.server");
    const codigo = await conferirCodigo(phone, data.code, getClientIp(getRequest()));
    if (!codigo.ok) return { ok: false, motivo: codigo.motivo === "limite" ? "limite" : "codigo" };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const inicio = Date.now();
    const { error } = await supabaseAdmin.rpc("lgpd_pedir_pelo_telefone", {
      _slug: data.slug,
      _fone: phone,
      _tipo: data.pedido.tipo,
      _campos: data.pedido.tipo === "correcao" ? data.pedido.campos : undefined,
    });
    // nunca o número nem o estabelecimento
    if (error) logger.error("[lgpd-pedidos] pedido pela página falhou", { codigo: error.code });
    const passou = Date.now() - inicio;
    await new Promise((ok) => setTimeout(ok, PASSO_MS - (passou % PASSO_MS)));
    return error ? { ok: false, motivo: "falha" } : { ok: true };
  });
