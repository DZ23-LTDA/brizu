import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";
import { codigoDeAcesso } from "@/lib/atendimento/mensagens-whatsapp";
import { logger } from "@/lib/infra/logger";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { getClientIp as getTrustedClientIp } from "@/lib/infra/rate-limit.server";
import { z } from "zod";
import { AVISO_ENTRE_COM_EMAIL } from "@/lib/conta/email-verdadeiro";
import { telefoneLoginBR } from "@/lib/comum/phone";

const SendInput = z.object({
  phone: z.string().min(8).max(20),
  turnstileToken: z.string().max(2048).optional(),
});
const VerifyInput = z.object({
  phone: z.string().min(8).max(20),
  code: z.string().regex(/^\d{6}$/),
});

const OTP_TTL_SECONDS = 5 * 60; // 5 minutos
const MAX_ATTEMPTS = 5;
const MAX_SENDS_PER_PHONE_10MIN = 3;
const MAX_SENDS_PER_IP_10MIN = 10;

function syntheticEmail(phone: string) {
  return `wa_${phone}@dz23.local`;
}

/** Só depois do código certo: antes dele a resposta é a mesma para todos, e ninguém descobre quem administra o quê. */
const RECUSA_DE_QUEM_ADMINISTRA = {
  ok: false,
  code: "CONTA_COM_PAPEL",
  error: AVISO_ENTRE_COM_EMAIL,
} as const;

async function hmacCode(code: string, phone: string): Promise<string> {
  const secret = lerAmbiente("OTP_HMAC_SECRET");
  if (!secret || secret.length < 16) {
    throw new Error("OTP_HMAC_SECRET ausente ou fraco");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${phone}:${code}`));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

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

    const rand = new Uint32Array(1);
    crypto.getRandomValues(rand);
    const code = String(100000 + (rand[0]! % 900000)).padStart(6, "0");
    const code_hash = await hmacCode(code, phone);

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
  .handler(async ({ data }) => {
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

    const code_hash = await hmacCode(data.code, phone);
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
    if (administra) return RECUSA_DE_QUEM_ADMINISTRA;

    const email = syntheticEmail(phone);

    // Garante usuário de forma idempotente (createUser conflita se já existe).
    const created = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: true,
      // sem `phone` aqui: se outra conta segurar o número, a criação falharia; o
      // banco grava o telefone junto com a prova, logo abaixo
      user_metadata: { phone, source: "whatsapp_otp" },
    });
    if (created.error && !/already|exists|registered/i.test(created.error.message)) {
      logger.error("[otp] createUser falhou", created.error);
      return { ok: false, error: "falha ao criar sessão" };
    }

    const { data: link, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email,
    });
    if (linkErr || !link?.properties?.hashed_token) {
      logger.error("[otp] generateLink falhou", linkErr);
      return { ok: false, error: "falha ao criar sessão" };
    }

    // O código provou o número: grava a prova e liga a ficha ANTES de existir
    // sessão (na 1ª vez, o que outra pessoa tenha deixado na conta cai). Sem
    // isso ter dado certo, não há sessão.
    const { data: prova, error: erroProva } = await supabaseAdmin.rpc(
      "brizu_confirmar_telefone_whatsapp",
      { _user_id: link.user.id, _fone: phone },
    );
    // ganhou o papel no meio deste login
    if (prova === "conta_com_papel") return RECUSA_DE_QUEM_ADMINISTRA;
    if (erroProva || !prova || prova === "sem_desarme") {
      logger.error("[otp] prova do telefone falhou", { codigo: erroProva?.code, prova });
      return { ok: false, error: "falha ao criar sessão" };
    }

    // Troca o hashed_token por uma sessão server-side e devolve apenas os tokens
    // ao cliente — nada de email interno nem hashed_token reutilizável.
    const { createClient } = await import("@supabase/supabase-js");
    const anon = createClient(
      lerAmbiente("SUPABASE_URL")!,
      lerAmbiente("SUPABASE_PUBLISHABLE_KEY")!,
      {
        auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
      },
    );
    const { data: session, error: vErr } = await anon.auth.verifyOtp({
      type: "magiclink",
      token_hash: link.properties.hashed_token,
    });
    if (vErr || !session?.session) {
      logger.error("[otp] verifyOtp server falhou", vErr);
      return { ok: false, error: "falha ao criar sessão" };
    }

    return {
      ok: true,
      access_token: session.session.access_token,
      refresh_token: session.session.refresh_token,
    };
  });
