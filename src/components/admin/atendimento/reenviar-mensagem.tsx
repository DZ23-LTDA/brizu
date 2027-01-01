import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";

import { LINK_QUE_NAO_VALE, temLinkEscondido } from "@/lib/atendimento/aviso-de-envio";
import { linkDaMensagemAbre } from "@/lib/atendimento/whatsapp-inbox.functions";

type Props = {
  mensagem: { id: string; body: string };
  conversationId: string;
  shopId: string;
  onRetry: (mensagem: { id: string; body: string }) => void;
  disabled: boolean;
};

function Botao({ mensagem, onRetry, disabled }: Props) {
  return (
    <button
      type="button"
      className="mt-1 font-semibold underline underline-offset-2"
      onClick={() => onRetry(mensagem)}
      disabled={disabled}
    >
      Tentar novamente
    </button>
  );
}

/** Pergunta ao servidor se o link ainda abre. Sem resposta, oferece o botão: o envio confere de novo. */
function BotaoComLink(props: Props) {
  const { mensagem, conversationId, shopId } = props;
  const conferir = useServerFn(linkDaMensagemAbre);
  const { data, isPending } = useQuery({
    queryKey: ["atend-link", shopId, mensagem.id],
    queryFn: () => conferir({ data: { conversationId, shopId, messageId: mensagem.id } }),
  });
  if (isPending) return <p className="mt-1">Conferindo o link do horário…</p>;
  if (data && !data.abre) return <p className="mt-1">{LINK_QUE_NAO_VALE}</p>;
  return <Botao {...props} />;
}

/** "Tentar novamente", na mensagem que comprovadamente não saiu. */
export function ReenviarMensagem(props: Props) {
  return temLinkEscondido(props.mensagem.body) ? <BotaoComLink {...props} /> : <Botao {...props} />;
}
