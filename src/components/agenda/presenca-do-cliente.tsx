import { Badge } from "@/components/ui/badge";
import { formatDateBR, formatTimeBR } from "@/lib/format";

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

/** Quando foi o próprio cliente que cancelou, pelo link do lembrete. */
export function CanceladoPeloCliente({
  status,
  motivo,
  em,
}: {
  status: string;
  motivo: string | null | undefined;
  em: string | null | undefined;
}) {
  if (status !== "canceled" || motivo !== "cliente_link") return null;
  return (
    <span className="text-xs text-muted-foreground">
      Cancelado pelo cliente (link){em ? `, ${formatDateBR(em)} às ${formatTimeBR(em)}` : ""}
    </span>
  );
}

/** Só o link sem conta grava rescheduled_at sem rescheduled_by. */
export function RemarcadoPeloCliente({
  status,
  em,
  por,
}: {
  status: string;
  em: string | null | undefined;
  por: string | null | undefined;
}) {
  if (status === "canceled" || !em || por) return null;
  return (
    <span className="text-xs text-muted-foreground">
      Remarcado pelo cliente (link), {formatDateBR(em)} às {formatTimeBR(em)}
    </span>
  );
}
