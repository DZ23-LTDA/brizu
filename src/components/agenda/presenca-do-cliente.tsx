import { Badge } from "@/components/ui/badge";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";

/**
 * O que o cliente disse sobre vir (resposta ao lembrete). Não é o status da
 * loja; some quando o atendimento se encerra ou já passou sem resposta.
 */
export function PresencaDoCliente({
  encerrado,
  confirmadoEm,
  lembradoEm,
  inicio,
}: {
  encerrado: boolean;
  confirmadoEm: string | null | undefined;
  lembradoEm: string | null | undefined;
  inicio: string;
}) {
  if (encerrado) return null;
  if (confirmadoEm) return <Badge variant="secondary">Cliente confirmou</Badge>;
  if (!lembradoEm || new Date(inicio) <= new Date()) return null;
  return <Badge variant="outline">Sem resposta ao lembrete</Badge>;
}

/** Por onde o próprio cliente cancelou (cancellation_reason). */
const CANAL: Record<string, string> = { cliente_link: "link", cliente_whatsapp: "WhatsApp" };

/** Quando foi o próprio cliente que cancelou. */
export function CanceladoPeloCliente({
  status,
  motivo,
  em,
  fuso,
}: {
  status: string;
  motivo: string | null | undefined;
  em: string | null | undefined;
  /** Fuso da loja (shops.timezone). */
  fuso?: string;
}) {
  const canal = motivo && Object.hasOwn(CANAL, motivo) ? CANAL[motivo] : undefined;
  if (status !== "canceled" || !canal) return null;
  return (
    <span className="text-xs text-muted-foreground">
      Cancelado pelo cliente ({canal})
      {em ? `, ${formatDateBR(em, fuso)} às ${formatTimeBR(em, fuso)}` : ""}
    </span>
  );
}

/** Sem rescheduled_by: foi o cliente, pelo link ou pelo WhatsApp. */
export function RemarcadoPeloCliente({
  status,
  em,
  por,
  fuso,
}: {
  status: string;
  em: string | null | undefined;
  por: string | null | undefined;
  /** Fuso da loja (shops.timezone). */
  fuso?: string;
}) {
  if (status === "canceled" || !em || por) return null;
  return (
    <span className="text-xs text-muted-foreground">
      Remarcado pelo cliente, {formatDateBR(em, fuso)} às {formatTimeBR(em, fuso)}
    </span>
  );
}
