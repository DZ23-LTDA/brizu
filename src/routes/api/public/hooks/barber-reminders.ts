import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { deliverAppointmentMessage } from "@/lib/appointment-delivery.server";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

// Cron: roda a cada 15 min e envia lembretes 24h/2h antes + confirmação.
// Usa Evolution API por shop (whatsapp_instance_name + status='connected').
// /api/public/* já bypassa auth na borda; rate-limit por IP previne abuso.
export const Route = createFileRoute("/api/public/hooks/barber-reminders")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const provided = request.headers.get("x-cron-secret");
        const expected = process.env.CRON_SECRET;

        if (!expected || !provided) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(provided);
        const b = Buffer.from(expected);

        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const ip = getClientIp(request);
        const rl = await checkRateLimit(`barber-reminders:${ip}`, 12, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const now = Date.now();
        const win = (offsetH: number) => ({
          start: new Date(now + (offsetH - 0.5) * 3600 * 1000).toISOString(),
          end: new Date(now + (offsetH + 0.5) * 3600 * 1000).toISOString(),
        });

        const normalize = (raw: string): string | null => {
          const d = raw.replace(/\D/g, "");
          if (d.length < 10) return null;
          return d.length <= 11 ? `55${d}` : d;
        };
        const fmtDate = (iso: string) =>
          new Date(iso).toLocaleDateString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            day: "2-digit",
            month: "2-digit",
          });
        const fmtTime = (iso: string) =>
          new Date(iso).toLocaleTimeString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            hour: "2-digit",
            minute: "2-digit",
          });
        const fmt = (iso: string) => `${fmtDate(iso)} às ${fmtTime(iso)}`;

        type Row = {
          id: string;
          shop_id: string;
          starts_at: string;
          clients: { name: string; phone: string } | null;
          shops: { name: string } | null;
        };

        type ReminderConfig = {
          id: string;
          shop_id: string;
          offset_minutes: number;
          template: string;
        };

        const renderTemplate = (template: string, row: Row) =>
          template
            .replaceAll("{cliente}", row.clients?.name?.trim() || "cliente")
            .replaceAll("{hora}", fmtTime(row.starts_at))
            .replaceAll("{data}", fmtDate(row.starts_at))
            .replaceAll("{barbearia}", row.shops?.name?.trim() || "empresa")
            .replaceAll("{empresa}", row.shops?.name?.trim() || "empresa");

        async function processWindow(
          offsetH: number,
          field: "reminder_24h_sent_at" | "reminder_2h_sent_at",
          label: string,
        ) {
          const { start, end } = win(offsetH);
          const { data, error } = await supabaseAdmin
            .from("appointments")
            .select("id, shop_id, starts_at, clients(name, phone), shops(name)")
            .gte("starts_at", start)
            .lt("starts_at", end)
            .in("status", ["pending", "confirmed"])
            .is(field, null)
            .limit(200);
          if (error) throw error;
          let sent = 0;
          let skipped = 0;
          let replayed = 0;
          let recoveryRequired = 0;
          for (const raw of (data ?? []) as unknown as Row[]) {
            const phone = raw.clients?.phone ? normalize(raw.clients.phone) : null;
            if (!phone) {
              skipped++;
              continue;
            }
            const text = `Olá ${raw.clients?.name ?? ""}! Lembrete: você tem horário na ${raw.shops?.name ?? "empresa"} ${label} (${fmt(raw.starts_at)}). Te esperamos!`;
            const result = await deliverAppointmentMessage({
              appointmentId: raw.id,
              shopId: raw.shop_id,
              kind: field === "reminder_24h_sent_at" ? "reminder_24h" : "reminder_2h",
              phone,
              text,
            });
            if (result === "sent") sent++;
            else if (result === "skipped") skipped++;
            else if (result === "replayed") replayed++;
            else recoveryRequired++;
          }
          return { sent, skipped, replayed, recoveryRequired };
        }

        async function processConfirmations() {
          const { data, error } = await supabaseAdmin
            .from("appointments")
            .select("id, shop_id, starts_at, clients(name, phone), shops(name)")
            .gt("starts_at", new Date(now).toISOString())
            .in("status", ["pending", "confirmed"])
            .is("confirmation_sent_at", null)
            .limit(200);
          if (error) throw error;
          let sent = 0;
          let skipped = 0;
          let replayed = 0;
          let recoveryRequired = 0;
          for (const raw of (data ?? []) as unknown as Row[]) {
            const phone = raw.clients?.phone ? normalize(raw.clients.phone) : null;
            if (!phone) {
              skipped++;
              continue;
            }
            const text = `Olá ${raw.clients?.name ?? ""}! Seu horário na ${raw.shops?.name ?? "empresa"} está confirmado para ${fmt(raw.starts_at)}. Até lá!`;
            const result = await deliverAppointmentMessage({
              appointmentId: raw.id,
              shopId: raw.shop_id,
              kind: "confirmation",
              phone,
              text,
            });
            if (result === "sent") sent++;
            else if (result === "skipped") skipped++;
            else if (result === "replayed") replayed++;
            else recoveryRequired++;
          }
          return { sent, skipped, replayed, recoveryRequired };
        }

        async function processConfiguredReminders() {
          const configured = await supabaseAdmin
            .from("appointment_reminders")
            .select("id,shop_id,offset_minutes,template")
            .eq("active", true)
            .eq("channel", "whatsapp")
            .gt("offset_minutes", 0)
            .limit(100);
          if (configured.error) throw configured.error;

          let sent = 0;
          let skipped = 0;
          let replayed = 0;
          let recoveryRequired = 0;
          let configurations = 0;

          for (const reminder of (configured.data ?? []) as ReminderConfig[]) {
            configurations++;
            // O cron roda a cada 15 minutos. Uma janela de 16 minutos cobre
            // pequenos atrasos sem duplicar envio: a chave durável por
            // appointment+template absorve qualquer sobreposição.
            const target = now + reminder.offset_minutes * 60_000;
            const start = new Date(target - 8 * 60_000).toISOString();
            const end = new Date(target + 8 * 60_000).toISOString();
            const due = await supabaseAdmin
              .from("appointments")
              .select("id, shop_id, starts_at, clients(name, phone), shops(name)")
              .eq("shop_id", reminder.shop_id)
              .gte("starts_at", start)
              .lt("starts_at", end)
              .in("status", ["pending", "confirmed"])
              .limit(200);
            if (due.error) throw due.error;

            for (const raw of (due.data ?? []) as unknown as Row[]) {
              const phone = raw.clients?.phone ? normalize(raw.clients.phone) : null;
              if (!phone) {
                skipped++;
                continue;
              }
              const result = await deliverAppointmentMessage({
                appointmentId: raw.id,
                shopId: raw.shop_id,
                kind: "custom_reminder",
                reminderId: reminder.id,
                phone,
                text: renderTemplate(reminder.template, raw),
              });
              if (result === "sent") sent++;
              else if (result === "skipped") skipped++;
              else if (result === "replayed") replayed++;
              else recoveryRequired++;
            }
          }

          return { configurations, sent, skipped, replayed, recoveryRequired };
        }

        try {
          const rConf = await processConfirmations();
          const r24 = await processWindow(24, "reminder_24h_sent_at", "amanhã");
          const r2 = await processWindow(2, "reminder_2h_sent_at", "em ~2h");
          const configured = await processConfiguredReminders();
          const recoveryRequired =
            rConf.recoveryRequired +
            r24.recoveryRequired +
            r2.recoveryRequired +
            configured.recoveryRequired;
          return new Response(
            JSON.stringify({
              ok: recoveryRequired === 0,
              confirmation: rConf,
              r24,
              r2,
              configured,
            }),
            {
              status: recoveryRequired ? 503 : 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        } catch {
          logger.error("[barber-reminders] query or delivery persistence failed");
          return new Response(JSON.stringify({ ok: false, error: "appointment_delivery_failed" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }
      },
    },
  },
});
