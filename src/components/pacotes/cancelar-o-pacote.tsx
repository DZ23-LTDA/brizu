import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useUserContexts } from "@/hooks/use-contexts";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { formatCents, formatDateBR } from "@/lib/comum/format";
import {
  cancelarOPacote,
  lerCancelamentosDosPacotes,
  TEXTOS_DO_CANCELAMENTO,
} from "@/lib/financeiro/cancelar-o-pacote";

const chaveDoCache = (loja: string) => ["cancelamentos-dos-pacotes", loja];

/** O papel de quem está na tela neste estabelecimento; o banco confere de novo. */
function usePapel(loja: string) {
  const { contexts } = useUserContexts();
  return contexts.find((c) => c.kind === "admin" && c.shopId === loja)?.role;
}

/** Cancelar sem devolver (migração 20261124003583). Pacote pago: só dona e sócia; sem valor: a gestão. */
export function CancelarOPacote({
  loja,
  pacote,
  onDevolver,
  aoMudar,
}: {
  loja: string;
  pacote: {
    id: string;
    nome: string;
    cliente: string;
    pago: number;
    usadas: number;
    total: number;
  };
  /** abre a janela em que a dona e a sócia devolvem o valor */
  onDevolver: () => void;
  aoMudar: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const qc = useQueryClient();
  const papel = usePapel(loja);
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");
  // o banco recusou: ao fechar a janela, a lista relê o que mudou (outra pessoa cancelou, a sessão acabou)
  const recusado = useRef(false);
  const pago = pacote.pago > 0;

  // enquanto o papel não chega, a dona não pode ler que só a dona cancela
  if (!papel) return null;
  if (pago && papel !== "owner") {
    return <p className="text-sm text-muted-foreground">{TEXTOS_DO_CANCELAMENTO.soDona}</p>;
  }
  if (papel !== "owner" && papel !== "admin" && papel !== "manager") return null;

  const perde = `${pacote.total - pacote.usadas} de ${pacote.total} sessões`;
  const campo = `cancelar-${pacote.id}`;

  function mudou() {
    recusado.current = false;
    void qc.invalidateQueries({ queryKey: chaveDoCache(loja) });
    aoMudar();
  }

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setMotivo("");
          setAberto(true);
        }}
      >
        <XCircle className="h-4 w-4 mr-1" /> Cancelar
      </Button>
      <ConfirmarAcao
        aberto={aberto}
        onFechar={() => {
          setAberto(false);
          if (recusado.current) mudou();
        }}
        titulo="Cancelar este pacote?"
        descricao={
          <span className="grid gap-2">
            <span>
              O pacote “{pacote.nome}”, de {pacote.cliente}, será cancelado, e {doRamo("o cliente")}{" "}
              perde {perde}.
            </span>
            {pago && (
              <>
                <span>
                  Foram pagos {formatCents(pacote.pago)}, e nada será devolvido. Para devolver, use
                  “Devolver o valor”.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="justify-self-start"
                  onClick={() => {
                    setAberto(false);
                    onDevolver();
                  }}
                >
                  Devolver o valor
                </Button>
              </>
            )}
            <Label htmlFor={campo} className="text-foreground">
              {doRamo("Motivo (o cliente não vê)")}
            </Label>
            <Textarea
              id={campo}
              value={motivo}
              maxLength={200}
              onChange={(e) => setMotivo(e.target.value)}
            />
          </span>
        }
        rotuloConfirmar="Cancelar pacote"
        rotuloCancelar="Voltar"
        onConfirmar={async () => {
          recusado.current = true;
          await cancelarOPacote(pacote.id, motivo);
          toast.success("Pacote cancelado. Nada foi devolvido.");
          mudou();
        }}
      />
    </>
  );
}

/** Quem cancelou sem devolver, quando e por quê. Só a gestão lê; o cancelado por devolução aparece em "Pagamento". */
export function RegistroDoCancelamento({
  loja,
  pacoteId,
  fuso,
}: {
  loja: string;
  pacoteId: string;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
}) {
  const papel = usePapel(loja);
  const leitura = useQuery({
    queryKey: chaveDoCache(loja),
    queryFn: () => lerCancelamentosDosPacotes(loja),
    enabled: papel === "owner" || papel === "admin" || papel === "manager",
  });
  if (leitura.isError) {
    return (
      <p className="text-sm text-muted-foreground">
        Não foi possível ler quem cancelou.{" "}
        <Button size="sm" variant="link" onClick={() => void leitura.refetch()}>
          Tentar de novo
        </Button>
      </p>
    );
  }
  const c = leitura.data?.get(pacoteId);
  if (!c) return null;
  return (
    <p className="text-sm text-muted-foreground">
      Cancelado em {formatDateBR(c.em, fuso)}
      {c.por && ` por ${c.por}`}, sem devolução{c.motivo ? `: ${c.motivo}` : "."}
    </p>
  );
}
