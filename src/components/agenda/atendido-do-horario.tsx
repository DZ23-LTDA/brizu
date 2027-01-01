import { fusoValido } from "@/lib/comum/datetime";
import { formatTimeBR } from "@/lib/comum/format";

/**
 * R61, fatia 4: quem é atendido, quando o horário da ficha foi marcado para outra
 * pessoa (appointments.atendido_nome), e quando quem agendou confirmou que podia
 * agendar para ela (atendido_declaracao_em). Só aparece para quem lê a ficha: sem a
 * ficha (fichaLegivel falso), o nome não aparece, como o resto do cadastro.
 */
export function AtendidoDoHorario({
  nome,
  confirmadoEm,
  fichaLegivel,
  fuso,
}: {
  nome: string | null | undefined;
  confirmadoEm: string | null | undefined;
  /** A ficha veio na leitura (quem não lê a ficha não lê o nome). */
  fichaLegivel: boolean;
  /** Fuso da loja (shops.timezone). */
  fuso: string;
}) {
  if (!fichaLegivel || !nome) return null;
  const quando = confirmadoEm
    ? `${new Date(confirmadoEm).toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        timeZone: fusoValido(fuso),
      })} ${formatTimeBR(confirmadoEm, fuso)}`
    : null;
  return (
    <div className="text-sm text-muted-foreground">
      Para {nome}
      {quando ? `, confirmado em ${quando}` : ""}
    </div>
  );
}
