import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { formatCents } from "@/lib/comum/format";
import type { Comissao } from "@/lib/financeiro/comissoes";
import { textoOuApagado } from "@/lib/lgpd/texto-apagado";

/**
 * De onde veio o valor, por que foi cancelada, e o que aconteceu depois: atendimento desfeito, serviço ou dinheiro devolvido.
 * Para a dona, também quem concluiu o atendimento.
 */
export function OrigemDaComissao({ comissao }: { comissao: Comissao }) {
  const doRamo = useTextoDoRamo();
  const { pacote, clube, servico_da_comanda: servico, diferenca_de } = comissao;
  const { desfeita, cancelada_porque, devolvida, concluido_por, concluido_em, sem_chegada } =
    comissao;
  // a dona já tratou da devolução: o lembrete do dinheiro não serve mais
  const devolvido = devolvida ? null : comissao.devolvido_centavos;
  const avisos = [desfeita, cancelada_porque, devolvida, devolvido, concluido_por, sem_chegada];
  if (![pacote, clube, servico, diferenca_de, ...avisos].some(Boolean)) return null;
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
      {servico && (
        <p>
          {servico.nome} na comanda: {servico.percentual.toLocaleString("pt-BR")}% de{" "}
          {formatCents(servico.base_centavos)}
        </p>
      )}
      {diferenca_de && <p>Diferença da comissão de {diferenca_de}</p>}
      {cancelada_porque && <p>O atendimento foi desfeito.</p>}
      {desfeita && (
        <p className="text-status-aviso-fg">Comissão já paga de um atendimento desfeito</p>
      )}
      {devolvida ? (
        <p className="[overflow-wrap:anywhere]">
          Serviço devolvido, {comissao.situacao === "paid" ? "valor passou ao saldo" : "tirada"} em{" "}
          {devolvida.em}: {textoOuApagado(devolvida.motivo)}
        </p>
      ) : null}
      {!!devolvido && (
        <p className="text-status-aviso-fg">
          {formatCents(devolvido)} {doRamo("devolvidos ao cliente")}{" "}
          {servico ? "nesta comanda" : "neste atendimento"}. A comissão não muda sozinha.
        </p>
      )}
    </div>
  );
}
