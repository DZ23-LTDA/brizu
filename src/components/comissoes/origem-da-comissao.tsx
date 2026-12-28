import { formatCents } from "@/lib/comum/format";
import type { Comissao } from "@/lib/financeiro/comissoes";

/** De onde veio o valor de uma sessão de pacote ou de um uso do clube, e o aviso da paga cujo atendimento foi desfeito. */
export function OrigemDaComissao({ comissao }: { comissao: Comissao }) {
  const { pacote, clube, desfeita } = comissao;
  if (!pacote && !clube && !desfeita) return null;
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
      {desfeita && <p className="text-status-aviso-fg">Atendimento desfeito depois do pagamento</p>}
    </div>
  );
}
