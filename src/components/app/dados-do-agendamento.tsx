import { NoSeuAparelho } from "@/components/horario/outro-relogio";
import { fusoDaLojaParaCliente, quandoNaLoja } from "@/lib/cliente/fuso-da-loja";
import { formatMoney } from "@/lib/comum/format";

/**
 * O miolo do cartão de um agendamento na conta do cliente (Próximos e Histórico).
 *
 * "Quando" lidera: é a pergunta de quem abre o app. O resto vem com rótulo, um dado por linha,
 * em vez de colado por ponto no meio. Dado que não veio (profissional sem preferência, nome da
 * loja ou do serviço que a leitura não trouxe) não ocupa linha.
 */
export function DadosDoAgendamento({
  inicio,
  fuso,
  servico,
  profissional,
  estabelecimento,
  valor,
  situacao,
}: {
  /** ISO do início do atendimento */
  inicio: string;
  /** shops.timezone; nulo quando a leitura da loja falhou */
  fuso: string | null;
  servico?: string | null;
  profissional?: string | null;
  estabelecimento?: string | null;
  valor: number;
  /** só no histórico: como o agendamento terminou */
  situacao?: string;
}) {
  const relogio = fusoDaLojaParaCliente(fuso);
  const linhas: Array<[rotulo: string, valor: string, numero?: boolean]> = [];
  if (servico) linhas.push(["Serviço", servico]);
  if (profissional) linhas.push(["Profissional", profissional]);
  if (estabelecimento) linhas.push(["Estabelecimento", estabelecimento]);
  linhas.push(["Valor", formatMoney(valor), true]);
  if (situacao) linhas.push(["Situação", situacao]);
  return (
    <>
      <p className="text-base font-semibold tabular-nums sm:text-lg">
        <time dateTime={inicio}>{quandoNaLoja(inicio, fuso)}</time>
      </p>
      <NoSeuAparelho inicio={inicio} fuso={relogio} />
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        {linhas.map(([rotulo, texto, numero]) => (
          <div key={rotulo} className="contents">
            <dt className="rotulo text-muted-foreground">{rotulo}</dt>
            <dd className={numero ? "tabular-nums" : "[overflow-wrap:anywhere]"}>{texto}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
