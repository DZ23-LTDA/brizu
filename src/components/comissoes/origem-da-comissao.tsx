import { formatCents } from "@/lib/comum/format";
import type { Comissao } from "@/lib/financeiro/comissoes";

/**
 * De onde veio o valor, por que foi cancelada, e os avisos: atendimento desfeito e dinheiro devolvido.
 * Para a dona, também quem concluiu o atendimento.
 */
export function OrigemDaComissao({ comissao }: { comissao: Comissao }) {
  const { pacote, clube, desfeita, diferenca_de, cancelada_porque, devolvido_centavos } = comissao;
  const { concluido_por, concluido_em, sem_chegada } = comissao;
  const avisos = [desfeita, cancelada_porque, devolvido_centavos, concluido_por, sem_chegada];
  if (![pacote, clube, diferenca_de, ...avisos].some(Boolean)) return null;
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
      {cancelada_porque && <p>O atendimento foi desfeito.</p>}
      {desfeita && (
        <p className="text-status-aviso-fg">Comissão já paga de um atendimento desfeito</p>
      )}
      {!!devolvido_centavos && (
        <p className="text-status-aviso-fg">
          {formatCents(devolvido_centavos)} devolvidos ao cliente neste atendimento. A comissão não
          muda sozinha.
        </p>
      )}
    </div>
  );
}
