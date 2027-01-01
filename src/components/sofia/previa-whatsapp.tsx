// Prévia de WhatsApp da Sofia com "Confirmar envio" e "Cancelar" (migração
// 20261124001930). O modelo nunca envia: a ferramenta send_whatsapp_message só
// devolve a prévia com um nonce; o clique manda só o nonce (com a loja e a
// conversa abertas) e o servidor consome no banco (uso único) antes de enviar o
// texto GRAVADO.
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  cancelarEnvioWhatsappSofia,
  confirmarEnvioWhatsappSofia,
} from "@/lib/sofia/sofia-envio-whatsapp.functions";
import type { PreviaWhatsapp } from "./previa-whatsapp-dados";

const MOTIVOS: Record<string, string> = {
  ja_usada: "Esta prévia já foi usada. Se nada chegou, peça à Sofia para preparar de novo.",
  vencida: "A prévia venceu. Peça à Sofia para preparar de novo.",
  nao_encontrada: "Prévia não encontrada para esta conversa.",
  sem_permissao: "Você não tem mais permissão para enviar por este estabelecimento.",
  conteudo_alterado: "O conteúdo da prévia não confere. Nada foi enviado.",
  confirmacao_indisponivel: "Não foi possível confirmar agora. Nada foi enviado.",
  numero_saiu_da_conta:
    "Este telefone saiu da conta do cliente e pode ser de outra pessoa. Confirme o número na ficha. Nada foi enviado.",
  envio_incerto:
    "O envio ficou incerto: a mensagem pode ter saído. Confira no WhatsApp; ela não será reenviada automaticamente.",
};

/**
 * Prévia de WhatsApp com "Confirmar envio" e "Cancelar". O botão manda só o
 * nonce (com a loja e a conversa abertas); o servidor consome no banco (uso
 * único) e envia o texto gravado. Nada sai sem o clique.
 */
export function CartaoPreviaWhatsapp({
  previa,
  shopId,
  threadId,
}: {
  previa: PreviaWhatsapp;
  shopId: string | null;
  threadId: string;
}) {
  const confirmar = useServerFn(confirmarEnvioWhatsappSofia);
  const cancelar = useServerFn(cancelarEnvioWhatsappSofia);
  const [estado, setEstado] = useState<
    | { fase: "aguardando"; aviso?: string }
    | { fase: "trabalhando" }
    | { fase: "enviado" }
    | { fase: "cancelado" }
    | { fase: "recusado"; texto: string }
  >({ fase: "aguardando" });
  // nonce vigente do cartão: depois de "nada saiu", o servidor emite um novo
  const [nonce, setNonce] = useState(previa.nonce);
  // prazo do nonce vigente (o nonce novo do "nada saiu" vale 10 min de novo)
  const [venceEm, setVenceEm] = useState<string>(previa.expiresAt);

  // trava síncrona: um segundo clique antes de a tela redesenhar não chama de novo
  const emAndamento = useRef(false);
  const agir = async (acao: "confirmar" | "cancelar") => {
    if (!shopId || emAndamento.current) return;
    emAndamento.current = true;
    setEstado({ fase: "trabalhando" });
    const dados = { nonce, shopId, threadId };
    try {
      if (acao === "cancelar") {
        const r = await cancelar({ data: dados });
        setEstado(
          r.cancelada
            ? { fase: "cancelado" }
            : {
                fase: "recusado",
                texto:
                  "Não foi possível cancelar: a prévia já foi usada, venceu ou não é desta conversa.",
              },
        );
        return;
      }
      const r = await confirmar({ data: dados });
      if (r.status === "retry") {
        // nada saiu: o servidor emitiu uma prévia nova; os botões voltam com ela
        setNonce(r.nonce);
        setVenceEm(r.venceEm);
        emAndamento.current = false;
        setEstado({
          fase: "aguardando",
          aviso:
            r.motivo === "substituida"
              ? "Esta prévia foi preparada de novo. Confira e confirme."
              : "Não foi enviado (nada saiu). Você pode tentar de novo.",
        });
        return;
      }
      if (r.status === "sent") setEstado({ fase: "enviado" });
      else
        setEstado({
          fase: "recusado",
          texto:
            MOTIVOS[r.motivo] ??
            (r.status === "error"
              ? "O envio não foi concluído. Confira no WhatsApp antes de tentar de novo."
              : "Nada foi enviado."),
        });
    } catch {
      // a resposta não chegou: tentar de novo é seguro (o nonce é de uso único
      // no banco e a mesma confirmação nunca sai duas vezes)
      emAndamento.current = false;
      setEstado({
        fase: "aguardando",
        aviso: "Falha ao falar com o servidor. Tente de novo; o que já saiu não sai de novo.",
      });
    }
  };

  // nonce vencido (prévia velha do histórico, ou o prazo passou com a tela
  // aberta): sem botões, só o aviso. Redesenha sozinho no fim do prazo.
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const fim = venceEm === "" ? NaN : Date.parse(venceEm);
    if (!Number.isFinite(fim) || fim <= Date.now()) return;
    const relogio = setTimeout(() => setAgora(Date.now()), fim - Date.now() + 50);
    return () => clearTimeout(relogio);
  }, [venceEm]);
  const vencida = venceEm !== "" && Date.parse(venceEm) <= agora;

  return (
    <div
      className="not-prose mt-2 rounded-md border border-border bg-background p-3 text-sm"
      data-testid="previa-whatsapp"
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
        <MessageCircle className="h-3.5 w-3.5" /> WhatsApp para {previa.to}
      </div>
      <p className="whitespace-pre-wrap mb-2">{previa.text}</p>
      {estado.fase === "aguardando" && vencida ? (
        <div role="status" className="text-xs">
          {MOTIVOS.vencida}
        </div>
      ) : null}
      {estado.fase === "aguardando" && estado.aviso && (
        <div role="status" className="text-xs mb-2">
          {estado.aviso}
        </div>
      )}
      {(estado.fase === "aguardando" && !vencida) || estado.fase === "trabalhando" ? (
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            disabled={estado.fase === "trabalhando" || !shopId}
            onClick={() => agir("confirmar")}
          >
            {estado.fase === "trabalhando" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Confirmar envio
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={estado.fase === "trabalhando" || !shopId}
            onClick={() => agir("cancelar")}
          >
            Cancelar
          </Button>
        </div>
      ) : estado.fase === "aguardando" ? null : (
        <div role="status" className="text-xs">
          {estado.fase === "enviado" && "Mensagem enviada."}
          {estado.fase === "cancelado" && "Envio cancelado. Nada foi enviado."}
          {estado.fase === "recusado" && estado.texto}
        </div>
      )}
    </div>
  );
}
