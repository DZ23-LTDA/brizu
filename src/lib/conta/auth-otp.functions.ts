import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";
import { codigoDeAcesso } from "@/lib/atendimento/mensagens-whatsapp";
import { logger } from "@/lib/infra/logger";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { novoCodigo, resumoDoCodigo } from "@/lib/conta/codigo-com-segredo.server";
import { getClientIp as getTrustedClientIp } from "@/lib/infra/rate-limit.server";
import { z } from "zod";
import { telefoneLoginBR } from "@/lib/comum/phone";
import type { Entrada } from "@/lib/conta/entrada-whatsapp.server";

const SendInput = z.object({
  phone: z.string().min(8).max(20),
  turnstileToken: z.string().max(2048).optional(),
});
const VerifyInput = z.object({
  phone: z.string().min(8).max(20),
  code: z.string().regex(/^\d{6}$/),
  // o segredo deste navegador (reconhecer-aparelho.ts); sem ele, vale como aparelho novo
  aparelho: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
const PedidoInput = z.object({ pedido: z.string().uuid() });
const ConfirmarInput = PedidoInput.extend({ code: z.string().regex(/^\d{6}$/) });

const OTP_TTL_SECONDS = 5 * 60; // 5 minutos
const MAX_ATTEMPTS = 5;
const MAX_SENDS_PER_PHONE_10MIN = 3;
const MAX_SENDS_PER_IP_10MIN = 10;

async function rateLimit(key: string, limit: number, windowSeconds: number) {
  try {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    return await checkRateLimit(key, limit, windowSeconds);
  } catch {
    // Fail-closed for OTP
    return { allowed: false, count: 0, retryAfter: 60 };
  }
}

export const sendWhatsAppOtp = createServerFn({ method: "POST" })
  .validator((d: unknown) => SendInput.parse(d))
  .handler(async ({ data }) => {
    // mesma regra da tela (@/lib/comum/phone): 55 pelo tamanho, só número brasileiro
    const phone = telefoneLoginBR(data.phone);
    if (!phone) return { ok: false, error: "telefone inválido" };

    const ip = getTrustedClientIp(getRequest());
    // limite por IP primeiro (barato): o siteverify é uma chamada externa.
    // O limite por TELEFONE só conta depois do captcha — senão um robô sem
    // token esgotaria a cota da vítima e a impediria de receber o código.
    // orçamento próprio para tentativas de captcha (mais folgado): recusas de
    // robô não gastam a cota de ENVIO do IP (redes compartilhadas, NAT)
    const tentativasIp = await rateLimit(`otp:captcha:ip:${ip}`, MAX_SENDS_PER_IP_10MIN * 3, 600);
    if (!tentativasIp.allowed) {
      return { ok: false, error: "muitas solicitações, aguarde" };
    }
    // "não sou robô" antes de gastar uma mensagem de WhatsApp
    const { verificarTurnstile } = await import("@/lib/conta/turnstile.server");
    const humano = await verificarTurnstile(data.turnstileToken, "login_whatsapp", ip);
    if (!humano.ok) {
      const indisponivel = humano.motivo === "indisponivel";
      return {
        ok: false,
        code: indisponivel ? ("CAPTCHA_UNAVAILABLE" as const) : ("CAPTCHA_REQUIRED" as const),
        error: indisponivel
          ? "verificação indisponível, tente de novo"
          : "confirme que você não é um robô",
      };
    }
    const [byPhone, byIp] = await Promise.all([
      rateLimit(`otp:send:phone:${phone}`, MAX_SENDS_PER_PHONE_10MIN, 600),
      rateLimit(`otp:send:ip:${ip}`, MAX_SENDS_PER_IP_10MIN, 600),
    ]);
    if (!byPhone.allowed || !byIp.allowed) {
      return { ok: false, error: "muitas solicitações, aguarde" };
    }

    // a instância é conferida antes de gravar qualquer código
    const instance = lerAmbiente("OTP_WA_INSTANCE");
    if (!instance) {
      logger.error("[otp] OTP_WA_INSTANCE não configurada");
      return { ok: false, error: "serviço de OTP indisponível" };
    }
    // O código prova o telefone (R48): pela instância de uma loja, a equipe o leria. A regra é o formato do
    // nome, e não uma busca em shops: um valor gravado por uma loja não pode parar o login de todos.
    if (pareceInstanciaDeLoja(instance)) {
      logger.error("[otp] OTP_WA_INSTANCE tem o nome da instância de uma loja");
      return { ok: false, error: "serviço de OTP indisponível" };
    }

    const code = novoCodigo();
    const code_hash = await resumoDoCodigo(code, phone);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // throttle adicional defensivo via tabela (caso rate-limit RPC indisponível)
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { count } = await supabaseAdmin
      .from("wa_otp_codes")
      .select("id", { count: "exact", head: true })
      .eq("phone", phone)
      .gte("created_at", since);
    if ((count ?? 0) >= MAX_SENDS_PER_PHONE_10MIN) {
      return { ok: false, error: "muitas solicitações, aguarde" };
    }

    const expires_at = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();
    const { error: insErr } = await supabaseAdmin
      .from("wa_otp_codes")
      .insert({ phone, code_hash, expires_at });
    if (insErr) {
      logger.error("[otp] insert falhou", insErr);
      return { ok: false, error: "falha ao gerar código" };
    }

    const { sendText } = await import("@/lib/atendimento/evolution.server");
    try {
      await sendText(instance, phone, codigoDeAcesso(code));
    } catch (e) {
      logger.error("[otp] envio falhou", e);
      return { ok: false, error: "falha ao enviar código" };
    }
    return { ok: true };
  });

export const verifyWhatsAppOtp = createServerFn({ method: "POST" })
  .validator((d: unknown) => VerifyInput.parse(d))
  .handler(async ({ data }): Promise<Entrada> => {
    const phone = telefoneLoginBR(data.phone);
    if (!phone) return { ok: false, error: "código inválido" };

    const ip = getTrustedClientIp(getRequest());
    const [byPhone, byIp] = await Promise.all([
      rateLimit(`otp:verify:phone:${phone}`, 10, 600),
      rateLimit(`otp:verify:ip:${ip}`, 30, 600),
    ]);
    if (!byPhone.allowed || !byIp.allowed) {
      return { ok: false, error: "muitas tentativas, aguarde" };
    }

    const code_hash = await resumoDoCodigo(data.code, phone);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Busca o OTP mais recente ainda válido para o telefone (independente do código),
    // para conseguir incrementar tentativas mesmo quando o código está errado.
    const { data: latest } = await supabaseAdmin
      .from("wa_otp_codes")
      .select("id, attempts, expires_at, consumed_at, code_hash")
      .eq("phone", phone)
      .is("consumed_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!latest) return { ok: false, error: "código inválido" };
    if (new Date(latest.expires_at as string) < new Date()) {
      return { ok: false, error: "código expirado" };
    }
    if ((latest.attempts ?? 0) >= MAX_ATTEMPTS) {
      return { ok: false, error: "tentativas excedidas" };
    }

    // Reserva a tentativa ANTES de comparar: pedidos ao mesmo tempo leem o mesmo
    // número, e só um consegue passar dele (o limite vale de verdade).
    const tentativas = latest.attempts ?? 0;
    const { data: reservada, error: erroReserva } = await supabaseAdmin
      .from("wa_otp_codes")
      .update({ attempts: tentativas + 1 })
      .eq("id", latest.id)
      .eq("attempts", tentativas)
      .select("id");
    if (erroReserva || !reservada?.length) return { ok: false, error: "código inválido" };

    const matches = (latest.code_hash as string) === code_hash;
    if (!matches) return { ok: false, error: "código inválido" };

    // Invalida o OTP imediatamente para impedir replay: só quem muda a linha de
    // "não consumido" para consumido segue (dois pedidos ao mesmo tempo).
    const { data: consumido, error: erroConsumo } = await supabaseAdmin
      .from("wa_otp_codes")
      .update({ consumed_at: new Date().toISOString() })
      .eq("id", latest.id)
      .is("consumed_at", null)
      .select("id");
    if (erroConsumo || !consumido?.length) return { ok: false, error: "código inválido" };

    // Quem herda o número não entra na conta de quem administra um estabelecimento. Perguntado antes de tocar na conta;
    // a decisão que vale é a da confirmação, logo abaixo, com a conta presa no banco
    const { data: administra, error: erroPapel } = await supabaseAdmin.rpc(
      "brizu_whatsapp_de_quem_administra",
      { _fone: phone },
    );
    if (erroPapel || typeof administra !== "boolean") {
      logger.error("[otp] conferência do papel falhou", { codigo: erroPapel?.code });
      return { ok: false, error: "falha ao criar sessão" };
    }
    const { RECUSA_DE_QUEM_ADMINISTRA, entrarPeloWhatsapp } =
      await import("@/lib/conta/entrada-whatsapp.server");
    if (administra) return RECUSA_DE_QUEM_ADMINISTRA;
    // número parado, conta com e-mail e aparelho novo: quem decide é o banco (20261124003378 e 20261124003447)
    return entrarPeloWhatsapp(phone, data.aparelho);
  });

const MUITAS = { ok: false, error: "muitas tentativas, aguarde" } as const;

/** O código do e-mail, quando a conta tem um e o aparelho é novo. Cinco tentativas por pedido, contadas no banco. */
export const confirmarEntradaPorEmail = createServerFn({ method: "POST" })
  .validator((d: unknown) => ConfirmarInput.parse(d))
  .handler(async ({ data }): Promise<Entrada> => {
    const ip = getTrustedClientIp(getRequest());
    if (!(await rateLimit(`otp:email:ip:${ip}`, 30, 600)).allowed) return MUITAS;
    const { confirmarEntrada } = await import("@/lib/conta/entrada-whatsapp.server");
    return confirmarEntrada(data.pedido, data.code);
  });

/** "Este e-mail não é meu". O pedido só existe para quem acertou o código do WhatsApp. */
export const comecarContaVazia = createServerFn({ method: "POST" })
  .validator((d: unknown) => PedidoInput.parse(d))
  .handler(async ({ data }): Promise<Entrada> => {
    const ip = getTrustedClientIp(getRequest());
    if (!(await rateLimit(`otp:vazia:ip:${ip}`, 10, 3600)).allowed) return MUITAS;
    const { comecarContaVazia: comecar } = await import("@/lib/conta/entrada-whatsapp.server");
    return comecar(data.pedido);
  });
