/** O recibo desenhado, o mesmo para a equipe e para o cliente: imprimir, salvar em PDF e compartilhar. */
import { useEffect, useRef, useState } from "react";
import { Printer, Share2 } from "lucide-react";
import { toast } from "sonner";

import { FolhaDoCupom } from "@/components/comandas/papel-do-cupom";
import { Button } from "@/components/ui/button";
import { formatarCnpj } from "@/lib/comum/cnpj";
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import { guardarPapel, lerPapel, PAPEIS, type Papel } from "@/lib/comum/papel-do-cupom";
import {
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
  const emissao = `Emitido em ${formatDateBR(emitidoEm, fuso)} às ${formatTimeBR(emitidoEm, fuso)}`;
  const fechamento = comanda.fechadaEm
    ? `${formatDateBR(comanda.fechadaEm, fuso)} às ${formatTimeBR(comanda.fechadaEm, fuso)}`
    : null;

  const [papel, setPapel] = useState<Papel>(lerPapel);
  const temImpressao = typeof window.print === "function";
  const [naoAbriu, setNaoAbriu] = useState(false);
  const espera = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(espera.current), []);

  function imprimir() {
    // no aplicativo o print pode não fazer nada: sem o aviso "antes de imprimir", oferece compartilhar
    let abriu = false;
    const marcar = () => {
      abriu = true;
    };
    window.addEventListener("beforeprint", marcar, { once: true });
    setNaoAbriu(false);
    window.print();
    window.clearTimeout(espera.current);
    espera.current = window.setTimeout(() => {
      window.removeEventListener("beforeprint", marcar);
      if (!abriu) setNaoAbriu(true);
    }, 1000);
  }

  async function compartilhar() {
    const text = textoDoRecibo({
      estabelecimento,
      razaoSocial,
      cnpj,
      comanda,
      linhas,
      fechamento,
      emissao,
    });
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Recibo", text });
      } else {
        await navigator.clipboard.writeText(text);
        toast.success("Recibo copiado. Cole onde quiser enviar.");
      }
    } catch (erro) {
      // fechar a janela de compartilhar não é erro
      if (erro instanceof Error && erro.name === "AbortError") return;
      toast.error("Não foi possível compartilhar. Use Imprimir ou salvar em PDF.");
    }
  }

  const cupom = (
    <>
      <p className="text-base font-semibold [overflow-wrap:anywhere]">{estabelecimento}</p>
      {razaoSocial ? <p className="[overflow-wrap:anywhere]">Razão social: {razaoSocial}</p> : null}
      {cnpj ? <p>CNPJ: {formatarCnpj(cnpj)}</p> : null}
      <p className="text-muted-foreground">
        Comanda #{comanda.id.slice(0, 8)}
        {fechamento ? `, fechada em ${fechamento}` : null}
      </p>
      {comanda.cliente ? (
        <p className="[overflow-wrap:anywhere]">Cliente: {comanda.cliente}</p>
      ) : null}
      {comanda.profissional ? (
        <p className="[overflow-wrap:anywhere]">Atendimento com {comanda.profissional}</p>
      ) : null}
      <ul className="space-y-1 border-y border-border py-2">
        {comanda.itens.map((item, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {item.quantidade}× {item.nome}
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
              {formatCents(l.centavos)}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        {emissao}. {NAO_E_NOTA_FISCAL}
      </p>
    </>
  );

  return (
    <>
      <div className="space-y-3 text-sm">{cupom}</div>
      <FolhaDoCupom papel={papel}>
        <div className="space-y-2 p-[1mm]">{cupom}</div>
      </FolhaDoCupom>
      {temImpressao ? (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Papel
          <select
            className="min-h-11 rounded-md border border-input bg-background px-3"
            value={papel}
            onChange={(e) => {
              const novo = e.target.value as Papel;
              setPapel(novo);
              guardarPapel(novo);
            }}
          >
            {Object.entries(PAPEIS).map(([valor, p]) => (
              <option key={valor} value={valor}>
                {p.rotulo}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="nao-imprimir flex flex-wrap gap-2">
        {temImpressao ? (
          <Button type="button" variant="outline" className="min-h-11" onClick={imprimir}>
            <Printer className="h-4 w-4 shrink-0" aria-hidden="true" />
            Imprimir ou salvar em PDF
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => void compartilhar()}
        >
          <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          Compartilhar
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {!temImpressao || naoAbriu
          ? "Se a impressão não abrir neste aparelho, use Compartilhar."
          : ""}
      </p>
    </>
  );
}
