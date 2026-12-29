import { formatCents } from "@/lib/comum/format";
import type { Comissao } from "@/lib/financeiro/comissoes";

/**
 * De onde veio o valor (sessão de pacote, uso do clube ou diferença), o aviso da paga cujo atendimento foi desfeito e,
 * para a dona, quem concluiu o atendimento.
 */
export function OrigemDaComissao({ comissao }: { comissao: Comissao }) {
  const { pacote, clube, desfeita, concluido_por, concluido_em, sem_chegada, diferenca_de } =
    comissao;
  if (!pacote && !clube && !desfeita && !concluido_por && !sem_chegada && !diferenca_de) {
    return null;
  }
  return (
    <div className="text-xs text-muted-foreground">
      {pacote && (
        <p>
          Sessão {pacote.sessao}
          {pacote.sessoes ? ` de ${pacote.sessoes}` : ""} do pacote
          {pacote.nome ? ` ${pacote.nome}` : ""}: {pacote.percentual.toLocaleString("pt-BR")}% de{" "}
          {formatCents(pacote.base_centavos)}
        </p>
      )}
      {clube && (
        <p>
          Clube {clube.nome}: {clube.percentual.toLocaleString("pt-BR")}% de{" "}
          {formatCents(clube.base_centavos)}
        </p>
      )}
      {concluido_por && (
        <p>
          Concluído por {concluido_por}, {concluido_em}
        </p>
      )}
      {sem_chegada && <p>Sem chegada registrada</p>}
      {diferenca_de && <p>Diferença da comissão de {diferenca_de}</p>}
      {desfeita && <p className="text-status-aviso-fg">Atendimento desfeito depois do pagamento</p>}
    </div>
  );
}
