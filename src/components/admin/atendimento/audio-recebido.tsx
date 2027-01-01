import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { buscarMidiaRecebida } from "@/lib/atendimento/midia-recebida.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

const AUDIO_INDISPONIVEL =
  "Não foi possível buscar este áudio. Ouça no WhatsApp do estabelecimento.";

/** O áudio da conversa: ouvir ali mesmo e, no do cliente sem transcrição, o porquê. */
export function AudioRecebido({
  shopId,
  conversationId,
  messageId,
  enviado = false,
  transcrito,
}: {
  shopId: string;
  conversationId: string;
  messageId: string;
  /** foi o estabelecimento que mandou */
  enviado?: boolean;
  transcrito: boolean;
}) {
  const doRamo = useTextoDoRamo();
  const buscar = useServerFn(buscarMidiaRecebida);
  const [endereco, setEndereco] = useState<string | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // a conversa pode ser trocada durante a busca: o que chegar depois é descartado
  const naTela = useRef(true);
  useEffect(() => {
    naTela.current = true;
    return () => void (naTela.current = false);
  }, []);
  const tocador = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (!endereco) return;
    // o botão que tinha o foco saiu: quem usa teclado ou leitor de tela segue no tocador
    tocador.current?.focus();
    return () => URL.revokeObjectURL(endereco);
  }, [endereco]);

  const ouvir = async () => {
    setBuscando(true);
    setErro(null);
    try {
      const audio = await buscar({ data: { shopId, conversationId, messageId } });
      if (!naTela.current) return;
      if (audio.situacao !== "aberta") {
        if (audio.situacao !== "nao_entregue") setErro(AUDIO_INDISPONIVEL);
        else
          setErro(
            enviado
              ? "Este áudio não está mais disponível."
              : doRamo(
                  "O WhatsApp não entregou este áudio: ele pode ter expirado ou sido apagado. Se não abrir numa nova tentativa, peça ao cliente para mandar de novo.",
                ),
          );
        return;
      }
      const bytes = Uint8Array.from(atob(audio.base64), (c) => c.charCodeAt(0));
      setEndereco(URL.createObjectURL(new Blob([bytes], { type: audio.mimeType })));
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, "Não foi possível buscar este áudio. Tente de novo."));
    } finally {
      setBuscando(false);
    }
  };

  return (
    <div className="mt-2 space-y-1" aria-live="polite">
      {endereco ? (
        <audio
          ref={tocador}
          // nem todo navegador deixa focar um <audio> sem isto
          tabIndex={0}
          controls
          autoPlay
          src={endereco}
          aria-label={enviado ? "Áudio enviado" : doRamo("Áudio do cliente")}
          className="w-64 max-w-full"
        />
      ) : (
        <Button
          variant="outline"
          className="min-h-11 text-foreground"
          onClick={() => void ouvir()}
          disabled={buscando}
        >
          {buscando ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <Play className="h-4 w-4" aria-hidden />
          )}
          {buscando ? "Buscando o áudio…" : "Ouvir áudio"}
        </Button>
      )}
      {erro ? (
        <p role="alert" className="text-xs text-destructive">
          {erro}
        </p>
      ) : null}
      {transcrito || enviado ? null : (
        <p className="text-xs text-muted-foreground">
          Sem transcrição. Acontece com a Sofia desligada ou pausada, no limite de uso ou quando a
          transcrição falha.
        </p>
      )}
    </div>
  );
}
