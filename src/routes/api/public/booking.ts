/**
 * Public booking (guest, sem login) — Missão DZ23 §13-16.
 *
 * Segurança:
 * - PII NUNCA em URL ou log (só corpo JSON; logger recebe apenas códigos).
 * - Rate limit por IP via rate_limit_check (fail-closed).
 * - Idempotency-Key obrigatório (replay devolve a mesma resposta, 24h).
 * - Preço/duração com autoridade do servidor (RPC lê de services).
 * - Erro tipado BOOKING_CONFLICT para concorrência de slot.
 * - Execução via service_role; RPC restrita (sem grant para anon/authenticated).
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

const Body = z.object({
  shop_id: z.string().uuid(),
  professional_id: z.string().uuid(),
  service_id: z.string().uuid(),
  starts_at: z.string().datetime(),
  ends_at: z.string().datetime(),
  guest: z.object({
    name: z.string().min(2).max(120),
    phone: z.string().min(8).max(32),
    email: z.string().email().max(254).optional(),
  }),
  notes: z.string().max(500).optional(),
});

const IDEM_KEY = /^[A-Za-z0-9_-]{8,128}$/;
const BARBER_BUSINESS_TYPE = "barbearia";

/** Mapeia erros da RPC para o modelo de erro tipado (§49). */
function mapError(error: string): { status: number; code: string } {
  switch (error) {
    case "slot_taken":
    case "professional_busy_google_calendar":
      return { status: 409, code: "BOOKING_CONFLICT" };
    case "shop_not_found":
    case "shop_not_ready_for_booking":
    case "service_not_found":
      return { status: 404, code: "NOT_FOUND" };
    case "invalid_window":
    case "duration_mismatch":
    case "booking_too_far_ahead":
    case "guest_name_invalid":
    case "guest_phone_invalid":
    case "professional_required":
    case "professional_service_mismatch":
    case "outside_business_hours":
    case "shop_timezone_invalid":
      return { status: 400, code: "VALIDATION_ERROR" };
    case "idempotency_key_reused":
      return { status: 409, code: "IDEMPOTENCY_CONFLICT" };
    default:
      return { status: 502, code: "BACKEND_DEPENDENCY_ERROR" };
  }
}

export const Route = createFileRoute("/api/public/booking")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const json = (headers: Headers) => ({
          "Content-Type": "application/json",
          ...Object.fromEntries(headers),
        });

        // Rate limit por IP (fail-closed). Primeiro um orçamento folgado só para
        // TENTATIVAS (30/hora); a cota de AGENDAMENTO (10/hora) só conta depois
        // do "não sou robô" — robô sem token não esgota a cota de um IP
        // compartilhado (NAT, escritório).
        const ip = getClientIp(request);
        const tentativas = await checkRateLimit(`public_booking_captcha:${ip}`, 30, 3600);
        if (!tentativas.allowed) return tooManyRequests(tentativas.retryAfter);

        // "não sou robô": token no cabeçalho (fora do corpo, que gera a chave de
        // idempotência). TODA tentativa exige token: a tela pede um novo a cada
        // resposta, e a repetição com a mesma Idempotency-Key (resposta perdida)
        // chega à RPC idempotente, que devolve o mesmo agendamento.
        const { verificarTurnstile } = await import("@/lib/turnstile.server");
        const humano = await verificarTurnstile(
          request.headers.get("cf-turnstile-response"),
          "agendar",
          ip,
        );
        if (!humano.ok) {
          return new Response(
            JSON.stringify({
              ok: false,
              code: humano.motivo === "indisponivel" ? "CAPTCHA_UNAVAILABLE" : "CAPTCHA_REQUIRED",
            }),
            {
              status: humano.motivo === "indisponivel" ? 503 : 403,
              headers: json(new Headers()),
            },
          );
        }
        const rl = await checkRateLimit(`public_booking:${ip}`, 10, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        let body: z.infer<typeof Body>;
        try {
          body = Body.parse(await request.json());
        } catch {
          return new Response(JSON.stringify({ ok: false, code: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(new Headers()),
          });
        }

        const idemKey = request.headers.get("idempotency-key")?.trim() ?? "";
        if (!IDEM_KEY.test(idemKey)) {
          return new Response(JSON.stringify({ ok: false, code: "VALIDATION_ERROR" }), {
            status: 400,
            headers: json(new Headers()),
          });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // A rota Barber jamais pode gravar em um tenant de outro produto.
        const { data: shop, error: shopError } = await supabaseAdmin
          .from("shops")
          .select("business_type")
          .eq("id", body.shop_id)
          .maybeSingle();
        const businessType = shop?.business_type?.trim().toLowerCase();
        if (shopError || businessType !== BARBER_BUSINESS_TYPE) {
          return new Response(JSON.stringify({ ok: false, code: "NOT_FOUND" }), {
            status: 404,
            headers: json(new Headers()),
          });
        }

        const { data, error } = await supabaseAdmin.rpc("book_appointment_guest", {
          _shop_id: body.shop_id,
          _professional_id: body.professional_id,
          _service_id: body.service_id,
          _starts_at: body.starts_at,
          _ends_at: body.ends_at,
          _guest_name: body.guest.name,
          _guest_phone: body.guest.phone,
          _guest_email: body.guest.email ?? undefined,
          _notes: body.notes ?? undefined,
          _idempotency_key: idemKey,
        });

        if (error) {
          logger.error("public_booking_rpc_error", { code: error.code ?? "unknown" });
          return new Response(JSON.stringify({ ok: false, code: "BACKEND_DEPENDENCY_ERROR" }), {
            status: 502,
            headers: json(new Headers()),
          });
        }

        const row = (Array.isArray(data) ? data[0] : data) as
          | {
              ok: boolean;
              appointment_id: string | null;
              client_id: string | null;
              error: string | null;
            }
          | null
          | undefined;
        if (!row) {
          return new Response(JSON.stringify({ ok: false, code: "BACKEND_DEPENDENCY_ERROR" }), {
            status: 502,
            headers: json(new Headers()),
          });
        }

        if (!row.ok) {
          const mapped = mapError(row.error ?? "unknown");
          logger.info("public_booking_rejected", { code: mapped.code });
          return new Response(JSON.stringify({ ok: false, code: mapped.code }), {
            status: mapped.status,
            headers: json(new Headers()),
          });
        }

        if (row.appointment_id) {
          const { recordCompletedBooking } = await import("@/lib/marketplace-analytics.server");
          await recordCompletedBooking(row.appointment_id, body.shop_id);

          /*
           * Notificações do agendamento: o trigger do banco (trg_appointment_event)
           * grava o evento e as entradas de tempo real, Google e push na mesma
           * transação da reserva; a confirmação por WhatsApp sai pela rotina
           * barber-reminders (agendamentos futuros sem confirmation_sent_at), com
           * idempotência própria. Nada é emitido aqui — emitir de novo duplicava
           * push e Google (medido: 3 por agendamento) e, com a confirmação, mandaria
           * duas mensagens ao cliente.
           */
        }
        logger.info("public_booking_created", { appointment_id: row.appointment_id });
        return new Response(
          JSON.stringify({
            ok: true,
            code: "BOOKING_CREATED",
            appointment_id: row.appointment_id,
            starts_at: body.starts_at,
            ends_at: body.ends_at,
          }),
          { status: 201, headers: json(new Headers()) },
        );
      },
    },
  },
});
