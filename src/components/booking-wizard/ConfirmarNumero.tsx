import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatPhone } from "@/lib/comum/format";
import {
  mensagemDaProva,
  type ProvaDoNumero,
  type SituacaoDaProva,
} from "@/lib/atendimento/prova-do-numero";
import { situacaoDaProva } from "@/lib/atendimento/prova-do-numero.functions";
import { TOQUE } from "./passos";
import { enderecoDoLogin } from "./tentativa";

const PERGUNTA_A_CADA_MS = 3_000;
const DEMOROU_MS = 40_000;
const BOTAO = `min-h-11 ${TOQUE}`;

const semDdi = (numero: string) => formatPhone(numero.replace(/^55(?=\d{10,11}$)/, ""));

/** Espera a mensagem que prova o número (3448). O horário só é da pessoa depois da reserva: a tela diz isso. */
export function ConfirmarNumero({
  shop,
  prova,
  telefone,
  concluindo,
  onConfirmada,
  onOutroCodigo,
  onCorrigir,
}: {
  shop: { name: string; slug: string };
  prova: ProvaDoNumero;
  telefone: string;
  concluindo: boolean;
  onConfirmada: () => void;
  onOutroCodigo: () => void;
  onCorrigir: () => void;
}) {
  const [situacao, setSituacao] = useState<SituacaoDaProva>("esperando");
  const [demorou, setDemorou] = useState(false);
  const [semRede, setSemRede] = useState(false);
  const [semWhatsApp, setSemWhatsApp] = useState(false);
  const [copiada, setCopiada] = useState<"sim" | "falhou" | null>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const confirmou = useRef(onConfirmada);
  confirmou.current = onConfirmada;

  // código novo: o foco vai ao título uma vez; o que chega depois é anunciado sem tirar o foco de onde a pessoa está
  useEffect(() => {
    titulo.current?.focus();
  }, [prova.pedido]);

  useEffect(() => {
    let vivo = true;
    let perguntando = false;
    let falhas = 0;
    const relogio = window.setInterval(() => void perguntar(), PERGUNTA_A_CADA_MS);
    const demora = window.setTimeout(() => setDemorou(true), DEMOROU_MS);
    const parar = () => {
      vivo = false;
      window.clearInterval(relogio);
      window.clearTimeout(demora);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
    async function perguntar() {
      if (perguntando || !vivo) return;
      perguntando = true;
      try {
        const agora = await situacaoDaProva({
          data: { pedido: prova.pedido, segredo: prova.segredo },
        });
        if (!vivo) return;
        falhas = 0;
        setSemRede(false);
        setSituacao(agora);
        if (agora === "confirmada" || agora === "vencida") parar();
        if (agora === "confirmada") confirmou.current();
      } catch {
        falhas += 1;
        if (vivo && falhas >= 3) setSemRede(true);
      } finally {
        perguntando = false;
      }
    }
    // o celular congela a página enquanto o WhatsApp está na frente
    function aoVoltar() {
      if (document.visibilityState === "visible") void perguntar();
    }
    document.addEventListener("visibilitychange", aoVoltar);
    return parar;
  }, [prova.pedido, prova.segredo]);

  const mensagem = mensagemDaProva(shop.name, prova.codigo);
  const aviso = concluindo
    ? "Número confirmado. Marcando o horário…"
    : situacao === "confirmada"
      ? "Número confirmado."
      : situacao === "vencida"
        ? "Este código não vale mais. Gere outro."
        : situacao === "outro_numero"
          ? "A mensagem veio de outro número. Corrija o telefone ou envie do número certo."
          : situacao === "sem_numero"
            ? "A mensagem chegou, mas o WhatsApp não informou o seu número. Entre na sua conta ou ligue para o estabelecimento."
            : semRede
              ? "Sem conexão. Tentando de novo…"
              : demorou
                ? "Ainda não chegou. Confira se a mensagem foi enviada."
                : "Esperando a sua mensagem…";
  const semSaida = semWhatsApp || situacao === "sem_numero";

  return (
    <section
      aria-labelledby="confirmar-numero"
      data-testid="confirmar-numero"
      className="grid gap-3 rounded-md border border-primary bg-primary/5 p-4"
    >
      <h2
        id="confirmar-numero"
        ref={titulo}
        tabIndex={-1}
        className="font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Confirme o seu telefone
      </h2>
      <p className="text-sm">
        Envie a mensagem abaixo pelo WhatsApp do número {telefone} até as{" "}
        {new Date(prova.vence_em).toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
        })}
        . O horário só fica marcado depois disso.
      </p>
      <p
        className="whitespace-pre-line rounded-md border bg-background p-3 text-sm [overflow-wrap:anywhere]"
        data-testid="mensagem-da-prova"
      >
        {mensagem}
      </p>
      {situacao !== "vencida" && situacao !== "confirmada" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <Button asChild variant="outline" className={BOTAO}>
            <a
              href={`https://wa.me/${prova.numero}?text=${encodeURIComponent(mensagem)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Abrir o WhatsApp <span className="sr-only">(abre em nova aba)</span>
            </a>
          </Button>
          <Button
            type="button"
            variant="outline"
            className={BOTAO}
            aria-expanded={semSaida}
            onClick={() => setSemWhatsApp(true)}
          >
            Não uso WhatsApp
          </Button>
        </div>
      ) : null}
      <p role="status" className="text-sm font-medium">
        {aviso}
      </p>
      {semSaida ? (
        <p className="text-sm">
          <a
            href={enderecoDoLogin(shop.slug)}
            className="inline-flex min-h-11 items-center font-medium underline underline-offset-2"
          >
            Entre ou crie a sua conta
          </a>{" "}
          e volte para este horário, ou ligue para{" "}
          <a
            href={`tel:+${prova.numero}`}
            className="inline-flex min-h-11 items-center font-medium underline underline-offset-2"
          >
            {semDdi(prova.numero)}
          </a>
          .
        </p>
      ) : null}
      {concluindo || situacao === "confirmada" ? null : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            className={BOTAO}
            onClick={() =>
              void navigator.clipboard.writeText(mensagem).then(
                () => setCopiada("sim"),
                () => setCopiada("falhou"),
              )
            }
          >
            {copiada === "sim"
              ? "Mensagem copiada"
              : copiada === "falhou"
                ? "Selecione o texto e copie"
                : "Copiar a mensagem"}
          </Button>
          {demorou || situacao !== "esperando" ? (
            <>
              <Button type="button" variant="ghost" className={BOTAO} onClick={onOutroCodigo}>
                Gerar outro código
              </Button>
              <Button type="button" variant="ghost" className={BOTAO} onClick={onCorrigir}>
                Corrigir o telefone
              </Button>
            </>
          ) : null}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Para enviar de outro aparelho, mande a mensagem para {semDdi(prova.numero)}. Ela serve só
        para confirmar o número: não autoriza ofertas.
      </p>
    </section>
  );
}
