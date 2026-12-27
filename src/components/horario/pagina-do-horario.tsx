/**
 * Página do link do horário (/horario#token): ver, confirmar, cancelar e remarcar
 * sem conta. Fica fora do arquivo da rota de propósito: componente exportado pela
 * rota não é separado pelo TanStack e ia para o pacote de entrada de todas as
 * páginas (com o diálogo de confirmação e a remarcação).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarCheck, CalendarClock, CalendarX, Loader2, MessageCircle } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Remarcar } from "@/components/horario/remarcar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { AvisarAtraso } from "@/components/horario/avisar-atraso";
import { ComoChegarECalendario } from "@/components/horario/como-chegar-e-calendario";
import { NoSeuAparelho } from "@/components/horario/outro-relogio";
import { AvisoAoCliente } from "@/components/comunicados/aviso-ao-cliente";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";
import { outroRelogio } from "@/lib/cliente/fuso-da-loja";
import { telefoneBrasileiro, numeroDoWhatsApp } from "@/lib/loja/contato-loja";
import {
  compromissoDoHorario,
  enderecoDoHorario,
  rotaDoHorario,
} from "@/lib/horario/compromisso-do-horario";
import {
  chamarLink,
  PAGAMENTO_EM_CONTESTACAO,
  PORQUE_NAO_CANCELA,
  PORQUE_NAO_REMARCA,
  tokenDoEndereco,
  type Acao,
  type HorarioDoLink,
  type RespostaDoLink,
} from "@/lib/link-do-horario";

type SemHorario = "carregando" | "invalido" | "cancelado" | "espere" | "falha";
// um membro por estado: é o que deixa o TypeScript chegar ao "horario" por eliminação
type Tela =
  | { [N in SemHorario]: { nome: N } }[SemHorario]
  | { nome: "horario"; horario: HorarioDoLink };

function quando(h: HorarioDoLink): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: h.fuso,
    weekday: "long",
    day: "2-digit",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(h.inicio));
}

/** Conversa com a loja, já dizendo de qual horário se trata; null sem celular. */
function falarComALoja(h: HorarioDoLink): string | null {
  const numero = numeroDoWhatsApp(h.whatsapp, h.telefone);
  if (!numero) return null;
  const texto = `Olá! Preciso falar sobre o meu horário de ${quando(h)}.`;
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
}

function Aviso({ titulo, texto }: { titulo: string; texto: string }) {
  return (
    <Card className="p-6 text-center">
      <h1 className="text-xl font-bold">{titulo}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{texto}</p>
    </Card>
  );
}

/** Faz o pedido e devolve a tela que a resposta pede. */
async function pedirTela(acao: Acao, chave: string): Promise<Tela | null> {
  try {
    let r: RespostaDoLink = await chamarLink(acao, chave);
    // a regra mudou entre abrir e tocar (ex.: entrou na janela): mostra o motivo
    if (r.situacao === "recusado") r = await chamarLink("ver", chave);
    if (r.situacao === "ok") return { nome: "horario", horario: r.horario };
    // "horarios" é da escolha de novo horário (Remarcar), não muda a tela
    if (r.situacao === "horarios") return null;
    return r.situacao === "recusado" ? null : { nome: r.situacao };
  } catch {
    return { nome: "falha" };
  }
}

export function PaginaDoHorario() {
  const [token, setToken] = useState<string | null>(null);
  const [tela, setTela] = useState<Tela>({ nome: "carregando" });
  const [ocupado, setOcupado] = useState(false);
  const [confirmarCancelamento, setConfirmarCancelamento] = useState(false);
  const [remarcando, setRemarcando] = useState(false);
  const [remarcado, setRemarcado] = useState(false);

  // depois de um toque, o botão usado pode sumir (confirmar, cancelar, tentar de
  // novo): o foco vai ao título da tela nova, em vez de cair no <body>
  const area = useRef<HTMLElement>(null);
  const focarTitulo = useRef(false);
  useEffect(() => {
    if (!focarTitulo.current) return;
    const titulo = area.current?.querySelector("h1");
    if (!titulo) return;
    focarTitulo.current = false;
    titulo.tabIndex = -1;
    titulo.focus();
  }, [tela]);

  // toque repetido não vira segundo pedido (e não troca "cancelado" por "inválido")
  const emCurso = useRef(false);
  const pedir = useCallback(async (acao: Acao, chave: string) => {
    if (emCurso.current) return;
    emCurso.current = true;
    setOcupado(true);
    const proxima = await pedirTela(acao, chave);
    if (proxima) setTela(proxima);
    emCurso.current = false;
    setOcupado(false);
  }, []);

  // só no navegador: o que vem depois do "#" não chega ao servidor
  useEffect(() => {
    const chave = tokenDoEndereco(window.location.hash);
    setToken(chave);
    if (chave) void pedir("ver", chave);
    else setTela({ nome: "invalido" });
  }, [pedir]);

  // o horário novo (ou o link que morreu) volta para a tela principal
  const aoRemarcar = useCallback((novo: HorarioDoLink | null, remarcou: boolean) => {
    setRemarcando(false);
    setRemarcado(remarcou);
    focarTitulo.current = true;
    setTela(novo ? { nome: "horario", horario: novo } : { nome: "invalido" });
  }, []);

  return (
    <main ref={area} id="main-content" className="mx-auto w-full max-w-md px-4 py-8">
      {tela.nome === "carregando" ? (
        <div className="flex justify-center p-12" role="status" aria-label="Abrindo seu horário">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        </div>
      ) : tela.nome === "invalido" ? (
        <Aviso
          titulo="Este link não vale mais"
          texto="Ele pode ter vencido, já ter sido usado ou estar incompleto. Fale com o estabelecimento pelo WhatsApp."
        />
      ) : tela.nome === "cancelado" ? (
        <Aviso
          titulo="Horário cancelado"
          texto="O estabelecimento foi avisado. Quando quiser, é só marcar de novo."
        />
      ) : tela.nome === "espere" ? (
        <Aviso titulo="Muitas tentativas" texto="Aguarde alguns minutos e abra o link de novo." />
      ) : tela.nome === "falha" ? (
        <Card className="p-6 text-center" role="alert">
          <h1 className="text-xl font-bold">Seu horário</h1>
          <p className="mt-2 text-sm text-muted-foreground">Não foi possível concluir agora.</p>
          <Button
            type="button"
            variant="outline"
            className="mt-3"
            onClick={() => {
              focarTitulo.current = true;
              if (token) void pedir("ver", token);
            }}
          >
            Tentar de novo
          </Button>
        </Card>
      ) : (
        <>
          <AvisoAoCliente slug={tela.horario.slug} />
          <Horario
            h={tela.horario}
            ocupado={ocupado}
            remarcado={remarcado}
            onConfirmar={() => {
              focarTitulo.current = true;
              if (token) void pedir("confirmar", token);
            }}
            onCancelar={() => setConfirmarCancelamento(true)}
            onRemarcar={() => {
              setRemarcado(false);
              setRemarcando(true);
            }}
          >
            {remarcando && token && (
              <Remarcar
                token={token}
                horario={tela.horario}
                onPronto={aoRemarcar}
                onFechar={() => setRemarcando(false)}
              />
            )}
          </Horario>
        </>
      )}

      <AlertDialog open={confirmarCancelamento} onOpenChange={setConfirmarCancelamento}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar este horário?</AlertDialogTitle>
            <AlertDialogDescription>
              Cancelamento sem cobrança. O horário fica livre para outra pessoa. Não dá para
              desfazer por este link.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                focarTitulo.current = true;
                if (token) void pedir("cancelar", token);
              }}
            >
              Cancelar horário
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

function Horario({
  h,
  ocupado,
  remarcado,
  onConfirmar,
  onCancelar,
  onRemarcar,
  children,
}: {
  h: HorarioDoLink;
  ocupado: boolean;
  remarcado: boolean;
  onConfirmar: () => void;
  onCancelar: () => void;
  onRemarcar: () => void;
  /** a escolha do novo horário, quando aberta */
  children?: ReactNode;
}) {
  // fechada a escolha do novo horário, o foco volta ao botão que a abriu
  const botaoRemarcar = useRef<HTMLButtonElement>(null);
  const escolhendo = !!children;
  const estavaEscolhendo = useRef(escolhendo);
  useEffect(() => {
    if (estavaEscolhendo.current && !escolhendo) botaoRemarcar.current?.focus();
    estavaEscolhendo.current = escolhendo;
  }, [escolhendo]);
  const conversa = falarComALoja(h);
  const telefone = telefoneBrasileiro(h.telefone);
  const endereco = enderecoDoHorario(h);
  const compromisso = compromissoDoHorario(h, quando(h));
  const rota = rotaDoHorario(h);
  const outro = outroRelogio(h.inicio, h.fuso);
  return (
    <Card className="p-6">
      <p className="text-sm text-muted-foreground">{h.loja}</p>
      <h1 className="mt-1 text-xl font-bold first-letter:uppercase">
        {quando(h)}
        {outro && `, ${outro.daLoja}`}
      </h1>
      <NoSeuAparelho inicio={h.inicio} fuso={h.fuso} />
      <p className="mt-2 text-sm">
        {h.servico ?? "Serviço"}
        {h.profissional ? ` com ${h.profissional}` : ""}
      </p>
      {endereco && <p className="mt-1 text-sm text-muted-foreground">{endereco}</p>}
      {remarcado && (
        <p className="mt-3 text-sm font-medium" role="status">
          Horário remarcado. Até lá!
        </p>
      )}
      {h.confirmado && (
        <p className="mt-3 text-sm font-medium" role="status">
          Presença confirmada. Até lá!
        </p>
      )}
      {h.nao_cancela && (
        <p className="mt-3 rounded-md bg-muted px-3 py-2 text-sm">
          {h.em_contestacao
            ? PAGAMENTO_EM_CONTESTACAO
            : (PORQUE_NAO_CANCELA[h.nao_cancela] ??
              "Para cancelar este horário, fale com o estabelecimento.")}
        </p>
      )}
      {h.pago_online_centavos > 0 && (
        // o mesmo texto que o app mostra a quem tem conta
        <p className="mt-2 rounded-md bg-muted px-3 py-2 text-sm">
          {TEXTOS_DO_PAGO.cliente(h.pago_online_centavos)}
        </p>
      )}
      {h.nao_cancela && !conversa && !telefone && (
        <p className="mt-2 text-sm text-muted-foreground">
          O estabelecimento não cadastrou telefone. Fale com ele pelos canais que você já usa.
        </p>
      )}
      {!h.nao_cancela && (h.nao_remarca === "janela" || h.nao_remarca === "limite") && (
        <p className="mt-3 rounded-md bg-muted px-3 py-2 text-sm">
          {PORQUE_NAO_REMARCA[h.nao_remarca]}
        </p>
      )}
      <div className="mt-6 flex flex-col gap-2">
        {h.pode_confirmar && (
          <Button type="button" disabled={ocupado} onClick={onConfirmar}>
            <CalendarCheck className="mr-1 h-4 w-4" aria-hidden="true" />
            Vou comparecer
          </Button>
        )}
        {!conversa && telefone && (
          <Button asChild variant={h.nao_cancela ? "default" : "secondary"}>
            <a href={`tel:+${telefone}`}>Ligar para o estabelecimento</a>
          </Button>
        )}
        {conversa && (
          <Button asChild variant={h.nao_cancela ? "default" : "secondary"}>
            <a href={conversa} rel="noreferrer">
              <MessageCircle className="mr-1 h-4 w-4" aria-hidden="true" />
              Falar com o estabelecimento
            </a>
          </Button>
        )}
        <AvisarAtraso
          telefone={numeroDoWhatsApp(h.whatsapp, h.telefone)}
          inicio={h.inicio}
          fuso={h.fuso}
        />
        {!h.nao_remarca && !children && (
          <Button
            ref={botaoRemarcar}
            type="button"
            variant="outline"
            disabled={ocupado}
            onClick={onRemarcar}
          >
            <CalendarClock className="mr-1 h-4 w-4" aria-hidden="true" />
            Remarcar
          </Button>
        )}
        {!h.nao_cancela && (
          <Button type="button" variant="outline" disabled={ocupado} onClick={onCancelar}>
            <CalendarX className="mr-1 h-4 w-4" aria-hidden="true" />
            Cancelar horário
          </Button>
        )}
      </div>
      <ComoChegarECalendario compromisso={compromisso} rota={rota} className="mt-2 grid gap-2" />
      {children}
    </Card>
  );
}
