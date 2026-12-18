import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createHmac } from "crypto";

/**
 * Token por canal de push do Google Calendar.
 *
 * Derivado por HMAC do `channelId` com um segredo de servidor, para não exigir
 * coluna nova: o mesmo `channelId` produz sempre o mesmo token, então o `watch`
 * pode enviá-lo e o webhook recalculá-lo sem persistir nada.
 *
 * Devolve `null` quando não há segredo configurado — quem chama decide o que
 * fazer. Tanto o emissor (`watchCalendar`) quanto o receptor tratam isso como
 * fail-closed: canal que não teria como ser autenticado não é registrado, e
 * notificação sem token verificável não é aceita.
 *
 * Dois nomes são aceitos porque as duas linhas de trabalho convergidas usavam
 * nomes diferentes: `.env.example` traz `GCAL_WEBHOOK_SECRET`, enquanto docs,
 * runbooks e os testes de webhook já existentes usam
 * `GOOGLE_CALENDAR_WEBHOOK_SECRET`. Quebrar qualquer um dos dois seria derrubar
 * a integração em uma implantação já configurada.
 */
export function channelTokenFor(channelId: string): string | null {
  const secret =
    lerAmbiente("GCAL_WEBHOOK_SECRET") || lerAmbiente("GOOGLE_CALENDAR_WEBHOOK_SECRET");
  if (!secret) return null;
  return createHmac("sha256", secret).update(channelId).digest("hex");
}
