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
import { aniversarioPossivel } from "@/lib/lgpd/datas";
import { FORMATO_DO_SLUG } from "@/lib/loja/slugs-reservados";

const envio = z
  .object({
    phone: z.string().min(8).max(20),
    turnstileToken: z.string().max(2048).optional(),
    para: z.enum(["pedido", "numero_novo"]).optional(),
  })
  .strict();
/** Como a pessoa diz que o dado deve ficar. O número novo vem com o código mandado para ele. */
const comoFicar = z
  .object({
    nome: z.string().trim().min(1).max(120).optional(),
    aniversario: z.string().date().refine(aniversarioPossivel).optional(),
    telefone: z.string().min(8).max(20).optional(),
    codigoDoTelefone: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  })
  .strict()
  .refine((v) => Boolean(v.telefone) === Boolean(v.codigoDoTelefone));
const confirmacao = z
  .object({
    slug: z.string().regex(FORMATO_DO_SLUG),
    phone: z.string().min(8).max(20),
    code: z.string().regex(/^\d{6}$/),
    pedido: oQueSePede,
    comoFicar: comoFicar.optional(),
  })
  .strict();

/**
 * A resposta sai no próximo múltiplo deste tempo, contado do começo da gravação: a parte que muda com o cadastro leva
 * milissegundos, e só um banco travado por mais de 2 s chegaria ao múltiplo seguinte.
 */
const PASSO_MS = 2000;

type Envio = { ok: true } | { ok: false; motivo: "telefone" | "limite" | "robo" | "falha" };
type Confirmacao =
  | { ok: true }
  | { ok: false; motivo: "codigo" | "codigo_novo" | "limite" | "falha" };

export const enviarCodigoDeExclusao = createServerFn({ method: "POST" })
  .validator((d: unknown) => envio.parse(d))
  .handler(async ({ data }): Promise<Envio> => {
    const phone = paraEnvioWhatsApp(data.phone);
    if (!phone) return { ok: false, motivo: "telefone" };
    const { enviarCodigo } = await import("@/lib/conta/codigo-de-exclusao.server");
    const r = await enviarCodigo(phone, data.turnstileToken, getClientIp(getRequest()), data.para);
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
    const ip = getClientIp(getRequest());
    const valores: Record<string, string> = {};
    if (data.pedido.tipo === "correcao" && data.comoFicar) {
      const { nome, aniversario, telefone, codigoDoTelefone } = data.comoFicar;
      if (nome) valores.nome = nome;
      if (aniversario) valores.aniversario = aniversario;
      if (telefone && codigoDoTelefone && data.pedido.campos.includes("telefone")) {
        // o número novo é conferido primeiro: errando ele, o código do cadastro continua valendo
        const novo = paraEnvioWhatsApp(telefone);
        if (!novo) return { ok: false, motivo: "codigo_novo" };
        const prova = await conferirCodigo(novo, codigoDoTelefone, ip);
        if (!prova.ok)
          return { ok: false, motivo: prova.motivo === "limite" ? "limite" : "codigo_novo" };
        valores.telefone = novo;
      }
    }
    const codigo = await conferirCodigo(phone, data.code, ip);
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
    let falhouAoAnotar = false;
    if (!error && Object.keys(valores).length > 0) {
      const anotado = await supabaseAdmin.rpc("lgpd_anotar_valores_do_pedido", {
        _slug: data.slug,
        _fone: phone,
        _valores: valores,
      });
      if (anotado.error) {
        falhouAoAnotar = true;
        logger.error("[lgpd-pedidos] valor pedido não anotado", { codigo: anotado.error.code });
      }
    }
    const passou = Date.now() - inicio;
    await new Promise((ok) => setTimeout(ok, PASSO_MS - (passou % PASSO_MS)));
    return error || falhouAoAnotar ? { ok: false, motivo: "falha" } : { ok: true };
  });
