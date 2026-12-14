import { Badge } from "@/components/ui/badge";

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
