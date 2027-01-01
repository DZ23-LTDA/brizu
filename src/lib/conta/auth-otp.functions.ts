import { logger } from "@/lib/infra/logger";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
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

export const sendWhatsAppOtp = createServerFn({ method: "POST" })
  .validator((d: unknown) => SendInput.parse(d))
  .handler(async ({ data }) => {
    const { enviarCodigoDoWhatsapp } = await import("@/lib/conta/codigo-do-whatsapp.server");
    return enviarCodigoDoWhatsapp(data.phone, data.turnstileToken);
  });

export const verifyWhatsAppOtp = createServerFn({ method: "POST" })
  .validator((d: unknown) => VerifyInput.parse(d))
  .handler(async ({ data }): Promise<Entrada> => {
    const phone = telefoneLoginBR(data.phone);
    if (!phone) return { ok: false, error: "código inválido" };
    const { recusaDoCodigo } = await import("@/lib/conta/codigo-do-whatsapp.server");
    const recusa = await recusaDoCodigo(phone, data.code);
    if (recusa) return { ok: false, error: recusa };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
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
    const { rateLimit } = await import("@/lib/conta/codigo-do-whatsapp.server");
    if (!(await rateLimit(`otp:email:ip:${ip}`, 30, 600)).allowed) return MUITAS;
    const { confirmarEntrada } = await import("@/lib/conta/entrada-whatsapp.server");
    return confirmarEntrada(data.pedido, data.code);
  });

/** "Este e-mail não é meu". O pedido só existe para quem acertou o código do WhatsApp. */
export const comecarContaVazia = createServerFn({ method: "POST" })
  .validator((d: unknown) => PedidoInput.parse(d))
  .handler(async ({ data }): Promise<Entrada> => {
    const ip = getTrustedClientIp(getRequest());
    const { rateLimit } = await import("@/lib/conta/codigo-do-whatsapp.server");
    if (!(await rateLimit(`otp:vazia:ip:${ip}`, 10, 3600)).allowed) return MUITAS;
    const { comecarContaVazia: comecar } = await import("@/lib/conta/entrada-whatsapp.server");
    return comecar(data.pedido);
  });
