import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Download, FileText, Loader2, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { buscarMidiaRecebida } from "@/lib/atendimento/midia-recebida.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import type { Message } from "./types";

type Estado =
  | { fase: "parado" | "buscando" }
  | { fase: "aberta"; tipo: "foto" | "video" | "pdf"; endereco: string }
  | { fase: "falhou"; aviso: string; repetir: boolean };

const NAO_DEU = "Não foi possível buscar este arquivo. Tente de novo.";

/** As fotos vêm uma por vez: o servidor só abre duas por pessoa. Uma busca presa não segura as outras para sempre. */
let fila: Promise<unknown> = Promise.resolve();
function naVez<T>(trabalho: () => Promise<T>): Promise<T> {
  const minha = fila.then(trabalho);
  fila = Promise.race([
    minha.catch(() => undefined),
    fila.then(() => new Promise((r) => setTimeout(r, 45_000))),
  ]);
  return minha;
}

/** PDF é sempre baixado: aberto aqui, rodaria o que viesse dentro dele. */
function baixarPdf(endereco: string, nome: string) {
  const a = document.createElement("a");
  a.href = endereco;
  a.download = nome;
  // solto, o Safari ignora o download e abre o arquivo
  document.body.append(a);
  a.click();
  a.remove();
}

function nomeDoPdf(texto: string | null) {
  // sem barras nem caracteres invisíveis, que trocariam a pasta ou o fim do nome
  const nome = (texto ?? "")
    .split("\n")[0]!
    .replace(/[\p{C}\\/:*?"<>|]/gu, "")
    .trim();
  return /\.pdf$/i.test(nome) ? nome : `${nome.replace(/^\[.*\]$/, "") || "documento"}.pdf`;
}

/**
 * Foto, figurinha, vídeo ou documento da conversa. A foto carrega quando aparece na tela; vídeo e
 * documento, só quando a pessoa pede. Nada fica guardado: o arquivo sai da memória com a conversa.
 */
export function MidiaDaConversa({
  shopId,
  conversationId,
  mensagem,
}: {
  shopId: string;
  conversationId: string;
  mensagem: Pick<Message, "id" | "media_type" | "body" | "direction">;
}) {
  const doRamo = useTextoDoRamo();
  const buscar = useServerFn(buscarMidiaRecebida);
  const [estado, setEstado] = useState<Estado>({ fase: "parado" });
  const [ampliada, setAmpliada] = useState(false);
  const naTela = useRef(true);
  const aVista = useRef(false);
  const caixa = useRef<HTMLDivElement>(null);
  const pedida = useRef(false);

  const messageId = mensagem.id;
  const doCliente = mensagem.direction === "inbound";
  const ehFoto = mensagem.media_type === "image" || mensagem.media_type === "sticker";
  const nome = nomeDoPdf(mensagem.body);
  const naoMostramos = doCliente
    ? doRamo("Não conseguimos mostrar este arquivo. Peça para o cliente enviar de outro jeito.")
    : "Não conseguimos mostrar este arquivo. Veja no WhatsApp do estabelecimento.";

  useEffect(() => {
    naTela.current = true;
    return () => void (naTela.current = false);
  }, []);
  const endereco = estado.fase === "aberta" ? estado.endereco : null;
  useEffect(() => {
    if (!endereco) return;
    return () => URL.revokeObjectURL(endereco);
  }, [endereco]);

  // o botão que tinha o foco saiu: quem usa teclado ou leitor de tela segue no que entrou no lugar
  useEffect(() => {
    if (!pedida.current || (estado.fase !== "aberta" && estado.fase !== "falhou")) return;
    pedida.current = false;
    if (document.activeElement === document.body) {
      caixa.current?.querySelector<HTMLElement>("video, button, [role=alert]")?.focus();
    }
  }, [estado.fase]);

  const abrir = useCallback(
    async (pedidaPelaPessoa: boolean) => {
      pedida.current = pedidaPelaPessoa;
      setEstado({ fase: "buscando" });
      const pedir = () => buscar({ data: { shopId, conversationId, messageId } });
      try {
        const midia = pedidaPelaPessoa
          ? await pedir()
          : // passou da tela antes da vez: não busca, e volta a pedir quando reaparecer
            await naVez(async () => (naTela.current && aVista.current ? pedir() : null));
        if (!naTela.current) return;
        if (!midia) return setEstado({ fase: "parado" });
        if (midia.situacao === "nao_entregue") {
          return setEstado({
            fase: "falhou",
            aviso: "Este arquivo não está mais disponível.",
            repetir: true,
          });
        }
        if (midia.situacao !== "aberta" || midia.tipo === "audio") {
          return setEstado({ fase: "falhou", aviso: naoMostramos, repetir: false });
        }
        const bytes = Uint8Array.from(atob(midia.base64), (c) => c.charCodeAt(0));
        const novo = URL.createObjectURL(new Blob([bytes], { type: midia.mimeType }));
        setEstado({ fase: "aberta", tipo: midia.tipo, endereco: novo });
        if (midia.tipo === "pdf" && pedidaPelaPessoa) baixarPdf(novo, nome);
      } catch (e) {
        if (!naTela.current) return;
        setEstado({ fase: "falhou", aviso: mensagemDeErroParaTela(e, NAO_DEU), repetir: true });
      }
    },
    [buscar, shopId, conversationId, messageId, naoMostramos, nome],
  );

  const esperando = ehFoto && estado.fase === "parado";
  useEffect(() => {
    if (!ehFoto || !caixa.current) return;
    if (typeof IntersectionObserver === "undefined") {
      aVista.current = true;
      if (esperando) void abrir(false);
      return;
    }
    const observador = new IntersectionObserver(([e]) => {
      aVista.current = !!e?.isIntersecting;
      if (aVista.current && esperando) void abrir(false);
    });
    observador.observe(caixa.current);
    return () => observador.disconnect();
  }, [ehFoto, esperando, abrir]);

  const naoAbriu = () => setEstado({ fase: "falhou", aviso: naoMostramos, repetir: false });
  const qual = mensagem.media_type === "sticker" ? "Figurinha" : "Foto";
  const legenda = `${qual} ${doCliente ? doRamo("do cliente") : "enviada"}`;

  let dentro;
  if (estado.fase === "aberta" && estado.tipo === "foto") {
    dentro = (
      <>
        <button
          type="button"
          onClick={() => setAmpliada(true)}
          aria-label={`Ampliar: ${legenda.toLowerCase()}`}
          className="block h-48 w-48 max-w-full cursor-pointer overflow-hidden rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <img
            src={estado.endereco}
            alt=""
            onError={naoAbriu}
            className="h-full w-full object-contain"
          />
        </button>
        <Dialog open={ampliada} onOpenChange={setAmpliada}>
          <DialogContent aria-describedby={undefined} className="max-w-3xl">
            <DialogTitle className="text-base">{legenda}</DialogTitle>
            <img
              src={estado.endereco}
              alt={legenda}
              className="mx-auto max-h-[75dvh] max-w-full object-contain"
            />
          </DialogContent>
        </Dialog>
      </>
    );
  } else if (estado.fase === "aberta" && estado.tipo === "video") {
    dentro = (
      <video
        tabIndex={0}
        controls
        autoPlay
        playsInline
        src={estado.endereco}
        onError={naoAbriu}
        aria-label={doCliente ? doRamo("Vídeo do cliente") : "Vídeo enviado"}
        className="max-h-80 w-72 max-w-full rounded-lg bg-black"
      />
    );
  } else if (estado.fase === "aberta") {
    dentro = (
      <Button
        variant="outline"
        className="min-h-11 text-foreground"
        onClick={() => baixarPdf(estado.endereco, nome)}
      >
        <Download className="h-4 w-4" aria-hidden />
        Baixar PDF
      </Button>
    );
  } else if (estado.fase === "falhou") {
    dentro = (
      <div className="space-y-2">
        <p role="alert" tabIndex={-1} className="text-xs">
          {estado.aviso}
        </p>
        {estado.repetir ? (
          <Button
            variant="outline"
            className="min-h-11 text-foreground"
            onClick={() => void abrir(true)}
          >
            Tentar de novo
          </Button>
        ) : null}
      </div>
    );
  } else if (ehFoto) {
    dentro = (
      <p className="flex items-center gap-2 text-xs">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Carregando {qual.toLowerCase()}…
      </p>
    );
  } else {
    const ehVideo = mensagem.media_type === "video";
    const Icone = ehVideo ? Play : FileText;
    const parado = ehVideo
      ? "Ver vídeo"
      : /\.pdf$/i.test(mensagem.body?.split("\n")[0]?.trim() ?? "")
        ? "Baixar PDF"
        : "Abrir arquivo";
    dentro = (
      <Button
        variant="outline"
        className="min-h-11 text-foreground"
        disabled={estado.fase === "buscando"}
        onClick={() => void abrir(true)}
      >
        {estado.fase === "buscando" ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <Icone className="h-4 w-4" aria-hidden />
        )}
        {estado.fase === "buscando" ? "Carregando…" : parado}
      </Button>
    );
  }

  return (
    <div
      ref={caixa}
      aria-live="polite"
      // a foto ocupa o lugar dela antes de chegar: a conversa não pula
      className={ehFoto ? "my-1 flex min-h-48 w-48 max-w-full items-center justify-center" : "my-1"}
    >
      {dentro}
    </div>
  );
}
