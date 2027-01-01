import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  AVISO_DO_COMPROVANTE,
  ROTULO_DO_ESTADO,
  rotuloDoMetodo,
  rotuloDoTipo,
  type Comprovante,
} from "@/lib/cliente/comprovante";
import { formatarCnpj } from "@/lib/comum/cnpj";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";

// Ao imprimir, só o comprovante sai (a janela do diálogo sobre o resto da página).
const ESTILO_DE_IMPRESSAO = `@media print {
  body * { visibility: hidden !important; }
  #comprovante-impressao, #comprovante-impressao * { visibility: visible !important; }
  #comprovante-impressao { position: absolute; left: 0; top: 0; width: 100%; }
  .nao-imprimir { display: none !important; }
}`;

/** A regra de impressão do comprovante: vai junto da janela que o mostra. */
export function EstiloDeImpressaoDoComprovante() {
  return <style>{ESTILO_DE_IMPRESSAO}</style>;
}

/**
 * O comprovante em si, o MESMO para a conta (Próximos e Histórico) e para quem pagou como convidado
 * (tela do pagamento): estabelecimento (razão social e CNPJ só quando cadastrados), número, situação,
 * valor, estorno à vista, forma, datas no fuso do estabelecimento, serviço e a frase única.
 */
export function ConteudoDoComprovante({ comprovantes }: { comprovantes: Comprovante[] }) {
  return (
    <div id="comprovante-impressao" className="space-y-5">
      {comprovantes.map((comprovante) => (
        <UmComprovante key={comprovante.numero} comprovante={comprovante} />
      ))}
      <p className="text-xs text-muted-foreground">{AVISO_DO_COMPROVANTE}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="nao-imprimir"
        onClick={() => window.print()}
      >
        <Printer className="h-4 w-4 shrink-0" aria-hidden="true" />
        Imprimir ou salvar em PDF
      </Button>
    </div>
  );
}

function UmComprovante({ comprovante }: { comprovante: Comprovante }) {
  const fuso = comprovante.fuso;
  return (
    <section className="space-y-3" aria-label={`Comprovante ${comprovante.numero}`}>
      <p className="text-base font-semibold">{comprovante.estabelecimento}</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        {comprovante.razaoSocial ? (
          <Linha rotulo="Razão social" valor={comprovante.razaoSocial} />
        ) : null}
        {comprovante.cnpj ? <Linha rotulo="CNPJ" valor={formatarCnpj(comprovante.cnpj)} /> : null}
        <Linha rotulo="Comprovante" valor={comprovante.numero} />
        <Linha rotulo="Situação" valor={ROTULO_DO_ESTADO[comprovante.estado]} />
        <Linha
          rotulo={rotuloDoTipo(comprovante.tipo)}
          valor={formatarReais(comprovante.valorCentavos)}
        />
        {comprovante.estornadoCentavos > 0 ? (
          <Linha rotulo="Estornado" valor={formatarReais(comprovante.estornadoCentavos)} />
        ) : null}
        {comprovante.emAndamentoCentavos > 0 ? (
          <Linha rotulo="Devolução pedida" valor={formatarReais(comprovante.emAndamentoCentavos)} />
        ) : null}
        <Linha rotulo="Forma" valor={rotuloDoMetodo(comprovante.metodo)} />
        <Linha
          rotulo="Pago em"
          valor={`${formatDateBR(comprovante.pagoEm, fuso)} às ${formatTimeBR(comprovante.pagoEm, fuso)}`}
        />
        {comprovante.servico ? <Linha rotulo="Serviço" valor={comprovante.servico} /> : null}
        <Linha
          rotulo="Horário"
          valor={`${formatDateBR(comprovante.horario, fuso)} às ${formatTimeBR(comprovante.horario, fuso)}`}
        />
      </dl>
    </section>
  );
}

function Linha({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{rotulo}</dt>
      <dd className="tabular-nums [overflow-wrap:anywhere]">{valor}</dd>
    </div>
  );
}
