/** O recibo desenhado, o mesmo para a equipe e para o cliente: imprimir, salvar em PDF e compartilhar. */
import { CupomImpresso } from "@/components/comandas/cupom-impresso";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { formatarCnpj } from "@/lib/comum/cnpj";
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import {
  cupomDoRecibo,
  NOTA_DA_GORJETA,
  precoDeCada,
  textoDoRecibo,
  type ComandaDoRecibo,
  type LinhaDoRecibo,
} from "@/lib/financeiro/recibo-da-comanda";

export function ReciboImpresso({
  comanda,
  estabelecimento,
  razaoSocial,
  cnpj,
  fuso,
  linhas,
  emitidoEm,
}: {
  comanda: ComandaDoRecibo;
  estabelecimento: string;
  razaoSocial?: string | null;
  cnpj?: string | null;
  fuso: string;
  linhas: LinhaDoRecibo[];
  emitidoEm: string;
}) {
  const doRamo = useTextoDoRamo();
  const emissao = `Emitido em ${formatDateBR(emitidoEm, fuso)} às ${formatTimeBR(emitidoEm, fuso)}`;
  const fechamento = comanda.fechadaEm
    ? `${formatDateBR(comanda.fechadaEm, fuso)} às ${formatTimeBR(comanda.fechadaEm, fuso)}`
    : null;

  const cupom = (
    <>
      {/* quem emitiu e, separado, de que atendimento se trata */}
      <div>
        <p className="text-base font-semibold text-balance [overflow-wrap:anywhere]">
          {estabelecimento}
        </p>
        {razaoSocial ? (
          <p className="[overflow-wrap:anywhere]">Razão social: {razaoSocial}</p>
        ) : null}
        {cnpj ? <p>CNPJ: {formatarCnpj(cnpj)}</p> : null}
      </div>
      <div>
        <p className="text-muted-foreground">
          Comanda #{comanda.id.slice(0, 8)}
          {fechamento ? `, fechada em ${fechamento}` : null}
        </p>
        {comanda.cliente ? (
          <p className="[overflow-wrap:anywhere]">{doRamo`Cliente: ${comanda.cliente}`}</p>
        ) : null}
        {comanda.profissional ? (
          <p className="[overflow-wrap:anywhere]">Atendimento com {comanda.profissional}</p>
        ) : null}
      </div>
      <ul className="space-y-1 border-y border-border py-2">
        {comanda.itens.map((item, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {item.quantidade}× {item.nome}
              {precoDeCada(item) ? (
                <span className="block text-muted-foreground">{precoDeCada(item)}</span>
              ) : null}
            </span>
            <span className="shrink-0 tabular-nums">{formatCents(item.totalCentavos)}</span>
          </li>
        ))}
      </ul>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
        {linhas.map((l, i) => (
          <div key={i} className="contents">
            <dt className={l.destaque ? "font-semibold" : "text-muted-foreground"}>{l.rotulo}</dt>
            <dd className={`text-right tabular-nums ${l.destaque ? "font-semibold" : ""}`}>
              {l.menos ? (
                <>
                  <span aria-hidden="true">- {formatCents(l.centavos)}</span>
                  <span className="sr-only">menos {formatCents(l.centavos)}</span>
                </>
              ) : (
                formatCents(l.centavos)
              )}
            </dd>
          </div>
        ))}
      </dl>
      {linhas.some((l) => l.gorjeta) ? (
        <p className="text-xs text-muted-foreground">{NOTA_DA_GORJETA}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {emissao}. {NAO_E_NOTA_FISCAL}
      </p>
    </>
  );

  const escrito = {
    estabelecimento,
    razaoSocial,
    cnpj,
    comanda,
    linhas,
    fechamento,
    emissao,
    doRamo,
  };
  return (
    <CupomImpresso
      titulo="Recibo"
      texto={() => textoDoRecibo(escrito)}
      // o nome do arquivo não leva dado de ninguém
      pdf={{ nome: `cupom-${comanda.id.slice(0, 8)}.pdf`, cupom: () => cupomDoRecibo(escrito) }}
    >
      {cupom}
    </CupomImpresso>
  );
}
