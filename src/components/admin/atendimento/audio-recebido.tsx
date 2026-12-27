import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { buscarAudioRecebido } from "@/lib/atendimento/audio-recebido.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** O áudio que o cliente mandou: ouvir na própria conversa e, sem transcrição, o porquê. */
export function AudioRecebido({
  shopId,
  conversationId,
  messageId,
  transcrito,
}: {
  shopId: string;
  conversationId: string;
  messageId: string;
  transcrito: boolean;
}) {
  const doRamo = useTextoDoRamo();
  const buscar = useServerFn(buscarAudioRecebido);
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
      const { base64, mimeType } = await buscar({ data: { shopId, conversationId, messageId } });
      if (!naTela.current) return;
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      setEndereco(URL.createObjectURL(new Blob([bytes], { type: mimeType })));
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
          aria-label={doRamo("Áudio do cliente")}
          className="w-64 max-w-full"
        />
      ) : (
        <Button
          variant="outline"
          className="min-h-11"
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
      {transcrito ? null : (
        <p className="text-xs text-muted-foreground">
          Sem transcrição. Acontece com a Sofia desligada ou pausada, no limite de uso ou quando a
          transcrição falha.
        </p>
      )}
    </div>
  );
}
