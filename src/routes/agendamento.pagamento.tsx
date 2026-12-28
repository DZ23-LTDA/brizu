import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ComoChegarECalendario } from "@/components/horario/como-chegar-e-calendario";
import { contatosDaLoja } from "@/lib/loja/contato-loja";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { ComprovanteDoConvidado } from "@/components/app/comprovante-do-convidado";
import {
  guardarCompromissoDoPagamento,
  guardarLojaDoPagamento,
  guardarToken,
  lerCompromissoDoPagamento,
  lerLojaDoPagamento,
  lerToken,
  mensagemDoMotivo,
  pedirPagamento,
  urlDoCheckoutValida,
  type LojaDoPagamento,
  type MotivoIndisponivel,
  type SituacaoDoPagamento,
} from "@/lib/financeiro/pagamento-agendamento";
import {
  consultarPagamentoEReserva,
  faseDoPrazo,
  textoDaReserva,
} from "@/lib/financeiro/reserva-do-pagamento";
import { retomarEscolha } from "@/components/booking-wizard/pagamento-pendente";

type Busca = { status?: "ok" | "cancelado" | "pendente"; p?: string; motivo?: string };

export const Route = createFileRoute("/agendamento/pagamento")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    status:
      s.status === "ok" || s.status === "cancelado" || s.status === "pendente"
        ? s.status
        : undefined,
    p: typeof s.p === "string" && /^[0-9a-f-]{36}$/i.test(s.p) ? s.p : undefined,
    motivo: typeof s.motivo === "string" ? s.motivo.slice(0, 40) : undefined,
  }),
  head: () => privatePageMeta("Pagamento do agendamento — Brizu"),
  component: PagamentoDoAgendamentoPage,
});

const MOTIVOS: MotivoIndisponivel[] = [
  "agendamento_inexistente",
  "agendamento_encerrado",
  "subconta_inativa",
  "sem_meio",
  "taxa_invalida",
  "stripe_producao_bloqueada",
  "tentar_de_novo",
];

/** Depois de voltar da Stripe, o webhook leva alguns segundos para confirmar. */
const ESPERA_CONFIRMACAO_MS = 90 * 1000;
/** Pix pode levar minutos; depois disso, só pelo botão "Atualizar". */
const ESPERA_PIX_MS = 15 * 60 * 1000;
/** Intervalo cresce a cada consulta (4 s, 6 s, 9 s ... até 60 s): poupa o limite. */
const INTERVALO_INICIAL_MS = 4000;
const INTERVALO_MAXIMO_MS = 60 * 1000;

type Tela =
  | { fase: "carregando" }
  | { fase: "sem_token" }
  | {
      fase: "situacao";
      situacao: SituacaoDoPagamento;
      reservadoAte: string | null;
      nadaCobrado: boolean;
      consultadoEm: number;
    }
  | { fase: "erro"; mensagem: string };

/*
 * Volta da Stripe (?status=ok|cancelado&p=<pagamento>) ou desvio do assistente
 * (?status=pendente&motivo=...). Nada aqui afirma "pago" sem o servidor dizer:
 * a confirmação chega pelo webhook. Pix gerado e não compensado aparece como
 * "aguardando confirmação", nunca como pago.
 */
function PagamentoDoAgendamentoPage() {
  const { status, p, motivo } = Route.useSearch();
  const [tela, setTela] = useState<Tela>({ fase: "carregando" });
  const [abrindo, setAbrindo] = useState(false);
  // a loja não cobra online este agendamento: pagamento no local, sem botão
  const [semCobranca, setSemCobranca] = useState(false);
  const [aviso, setAviso] = useState<string | null>(
    motivo && (MOTIVOS as string[]).includes(motivo)
      ? mensagemDoMotivo(motivo as MotivoIndisponivel)
      : null,
  );
  const inicio = useRef(Date.now());
  const intervalo = useRef(INTERVALO_INICIAL_MS);
  const [rodada, setRodada] = useState(0);
  const token = typeof window === "undefined" ? null : lerToken(p);
  // lida depois da hidratação (o servidor não conhece a sessão do navegador) e
  // presa ao pagamento ou ao token que esta tela consulta: nunca a "última loja"
  const [loja, setLoja] = useState<LojaDoPagamento | null>(null);
  useEffect(() => {
    setLoja(lerLojaDoPagamento({ pagamentoId: p, token }));
  }, [p, token]);
  // o horário pago, guardado na hora de agendar, para o calendário
  const [compromisso, setCompromisso] =
    useState<ReturnType<typeof lerCompromissoDoPagamento>>(null);
  useEffect(() => {
    setCompromisso(lerCompromissoDoPagamento({ pagamentoId: p, token }));
  }, [p, token]);

  // token da chave ?p= que a tela mostra AGORA: resposta de uma consulta feita
  // com outro token (a URL mudou no meio) é descartada, nunca pintada aqui
  const tokenAtual = useRef(token);
  tokenAtual.current = token;
  // e, do mesmo token, só vale a consulta MAIS RECENTE (a automática e o
  // "Atualizar" podem terminar fora de ordem)
  const ultimaConsulta = useRef(0);
  useEffect(() => {
    setTela({ fase: "carregando" });
  }, [token]);

  const consultar = useCallback(async () => {
    if (!token) {
      setTela({ fase: "sem_token" });
      return;
    }
    const minha = ++ultimaConsulta.current;
    const vale = () => tokenAtual.current === token && ultimaConsulta.current === minha;
    try {
      // G6, item 8: com a situação vem o prazo real da reserva deste agendamento
      const r = await consultarPagamentoEReserva(token);
      if (!vale()) return;
      const consultadoEm = Date.now();
      setTela((antes) => ({
        fase: "situacao",
        situacao: r.situacao,
        // vencido, o servidor para de mandar o prazo: a tela não pode esquecer que venceu
        reservadoAte:
          r.reservadoAte ??
          (antes.fase === "situacao" &&
          antes.reservadoAte &&
          Date.parse(antes.reservadoAte) <= consultadoEm
            ? antes.reservadoAte
            : null),
        nadaCobrado: r.nadaCobrado,
        consultadoEm,
      }));
    } catch (e) {
      if (!vale()) return;
      const codigo = e instanceof Error ? e.message : "";
      if (codigo === "LIMITE") {
        // limite de consultas: mantém o que já sabe e espera mais antes da próxima
        intervalo.current = INTERVALO_MAXIMO_MS;
        setAviso("Muitas consultas seguidas. Aguarde um pouco e toque em Atualizar.");
        return;
      }
      setTela({
        fase: "erro",
        mensagem:
          codigo === "TOKEN_INVALIDO"
            ? "O prazo deste navegador acabou. Se você já pagou, o pagamento fica registrado no estabelecimento: peça o comprovante a ele ou entre na sua conta. Para pagar, peça um novo link à loja."
            : "Não foi possível consultar o pagamento agora.",
      });
    } finally {
      setRodada((r) => r + 1);
    }
  }, [token]);

  useEffect(() => {
    void consultar();
  }, [consultar]);

  // voltou dizendo "ok" ou o Pix está aguardando: consulta de novo por um tempo
  const situacao = tela.fase === "situacao" ? tela.situacao : null;
  const reservadoAte = tela.fase === "situacao" ? tela.reservadoAte : null;
  // relógio da contagem "faltam N minutos": anda a cada 5 s enquanto há reserva
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    if (!reservadoAte) return;
    setAgora(Date.now());
    const t = setInterval(() => setAgora(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [reservadoAte]);
  const aguardar =
    situacao === "aguardando" ||
    (status === "ok" && (situacao === "pendente" || situacao === "sem_cobranca"));
  const decorrido = () => Date.now() - inicio.current;
  const prazo = situacao === "aguardando" ? ESPERA_PIX_MS : ESPERA_CONFIRMACAO_MS;
  useEffect(() => {
    if (!aguardar || decorrido() > prazo) return;
    const espera = intervalo.current;
    intervalo.current = Math.min(Math.round(espera * 1.5), INTERVALO_MAXIMO_MS);
    const t = setTimeout(() => void consultar(), espera);
    return () => clearTimeout(t);
    // `rodada` reagenda depois de cada consulta
  }, [aguardar, prazo, rodada, consultar]);

  function atualizar() {
    setAviso(null);
    intervalo.current = INTERVALO_INICIAL_MS;
    inicio.current = Date.now();
    void consultar();
  }

  async function pagar() {
    if (!token) return;
    setAbrindo(true);
    setAviso(null);
    try {
      const r = await pedirPagamento(token);
      if (r.tipo === "checkout") {
        if (!urlDoCheckoutValida(r.url)) throw new Error("url");
        // a volta da Stripe traz ?p=<este pagamento>: o token tem de estar nessa chave
        guardarToken(token, r.pagamentoId);
        if (loja) guardarLojaDoPagamento(loja, token, r.pagamentoId);
        if (compromisso) guardarCompromissoDoPagamento(compromisso, token, r.pagamentoId);
        window.location.assign(r.url);
        return;
      }
      if (r.tipo === "sem_cobranca") {
        setSemCobranca(true);
        return;
      }
      if (r.tipo === "indisponivel") setAviso(mensagemDoMotivo(r.motivo));
      await consultar();
    } catch {
      setAviso("Não foi possível abrir o pagamento agora. Tente de novo em instantes.");
    } finally {
      setAbrindo(false);
    }
  }

  const esperando = aguardar && situacao !== "aguardando" && decorrido() <= ESPERA_CONFIRMACAO_MS;

  // prazo só existe enquanto dá para pagar
  const fase =
    !esperando && !semCobranca && (situacao === "pendente" || situacao === "sem_cobranca")
      ? faseDoPrazo(reservadoAte, agora)
      : "sem_prazo";
  const acabou = fase === "acabou";
  // só vale a confirmação pedida depois do fim: antes dele a pessoa ainda podia pagar
  const nadaCobrado =
    tela.fase === "situacao" &&
    tela.nadaCobrado &&
    !!reservadoAte &&
    tela.consultadoEm >= Date.parse(reservadoAte);
  useEffect(() => {
    if (acabou) void consultar();
  }, [acabou, consultar]);
  // falada só na virada de fase (a região fica vazia até o efeito, para ser anunciada)
  const [fala, setFala] = useState("");
  useEffect(() => {
    setFala(fase === "sem_prazo" ? "" : textoDaReserva(reservadoAte, Date.now(), nadaCobrado));
  }, [fase, reservadoAte, nadaCobrado]);

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      {loja ? <VitrineCabecalho loja={{ nome: loja.nome, href: `/${loja.slug}` }} /> : null}
      <main className="flex-1 px-4 py-10">
        <Card className="mx-auto max-w-md p-6 space-y-5">
          {tela.fase === "carregando" ? (
            <Estado icone="espera" titulo="Consultando o pagamento…" />
          ) : tela.fase === "sem_token" ? (
            <Estado
              icone="alerta"
              titulo="Abra o pagamento pelo mesmo navegador"
              texto="Não encontramos o agendamento nesta janela. Se você agendou em outro aparelho ou fechou o navegador, peça à loja um novo link de pagamento."
            />
          ) : tela.fase === "erro" ? (
            <Estado icone="alerta" titulo="Algo não saiu como esperado" texto={tela.mensagem} />
          ) : situacao === "pago" ? (
            <Estado
              icone="ok"
              titulo="Pagamento confirmado"
              texto="Seu agendamento está garantido. Se o estabelecimento usa o WhatsApp, a confirmação chega por lá."
            />
          ) : situacao === "aguardando" ? (
            <Estado
              icone="espera"
              titulo="Aguardando a confirmação do Pix"
              texto="Assim que o banco confirmar o Pix, seu agendamento fica garantido. Pode fechar esta página."
            />
          ) : situacao === "contestado" ? (
            <Estado
              icone="alerta"
              titulo="Pagamento contestado"
              texto="O pagamento deste agendamento foi contestado junto ao banco. Fale com a loja."
            />
          ) : situacao === "estornado" ? (
            <Estado
              icone="alerta"
              titulo="Pagamento devolvido"
              texto="O valor deste agendamento foi estornado. Fale com a loja se tiver dúvidas."
            />
          ) : esperando ? (
            <Estado
              icone="espera"
              titulo="Confirmando o pagamento…"
              texto="Isso leva alguns segundos."
            />
          ) : (
            <Estado
              icone="alerta"
              titulo={
                fase === "acabou"
                  ? "O prazo deste horário acabou"
                  : status === "cancelado"
                    ? "Pagamento não concluído"
                    : "Pagamento pendente"
              }
              texto={textoDaReserva(reservadoAte, agora, nadaCobrado)}
              // muda a cada minuto: quem fala as viradas é a região abaixo
              textoCalado
              destaque={fase === "cinco" || fase === "um"}
            />
          )}

          {/* montada desde o começo, senão o leitor de tela não anuncia a mudança */}
          <p role="status" className="sr-only">
            {fala}
          </p>

          {token &&
          tela.fase === "situacao" &&
          (situacao === "pago" || situacao === "estornado" || situacao === "contestado") ? (
            <ComprovanteDoConvidado token={token} />
          ) : null}

          {situacao === "pago" && compromisso ? (
            <ComoChegarECalendario
              compromisso={{
                ...compromisso,
                inicio: new Date(compromisso.inicio),
                fim: new Date(compromisso.fim),
              }}
              rota={compromisso.local ? contatosDaLoja({ address: compromisso.local }).rota : null}
            />
          ) : null}

          {aviso ? (
            <p role="alert" className="text-sm text-destructive">
              {aviso}
            </p>
          ) : null}

          {semCobranca ? (
            <p className="text-sm text-muted-foreground">
              Esta loja não cobra este agendamento online: o pagamento é feito no local.
            </p>
          ) : null}

          {token &&
          !semCobranca &&
          tela.fase === "situacao" &&
          // estorno total não impede pagar de novo (o agendamento pode seguir em aberto)
          (situacao === "pendente" || situacao === "sem_cobranca" || situacao === "estornado") &&
          !esperando &&
          !acabou ? (
            <Button className="w-full" onClick={() => void pagar()} disabled={abrindo}>
              {abrindo ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" />
              )}
              {status === "cancelado" ? "Tentar pagar de novo" : "Pagar agora"}
            </Button>
          ) : null}

          {acabou && nadaCobrado && loja ? (
            <Button asChild className="w-full">
              <Link
                to="/agendar/$shopSlug"
                params={{ shopSlug: loja.slug }}
                onClick={() => retomarEscolha(loja.slug)}
              >
                Escolher outro horário
              </Link>
            </Button>
          ) : null}

          {token &&
          (situacao === "aguardando" ||
            (acabou && !nadaCobrado) ||
            (tela.fase === "situacao" && aviso)) ? (
            <Button variant="outline" className="w-full" onClick={atualizar}>
              <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" />
              Atualizar
            </Button>
          ) : null}

          {/* vitrine isolada (G1): a volta é para a própria loja, nunca para o diretório */}
          {loja ? (
            <Button asChild variant="outline" className="w-full">
              <Link to="/$slug" params={{ slug: loja.slug }}>
                Voltar para {loja.nome}
              </Link>
            </Button>
          ) : null}
        </Card>
      </main>
      <VitrineRodape />
    </div>
  );
}

function Estado({
  icone,
  titulo,
  texto,
  textoCalado = false,
  destaque = false,
}: {
  icone: "ok" | "espera" | "alerta";
  titulo: string;
  texto?: string;
  textoCalado?: boolean;
  destaque?: boolean;
}) {
  const Icone = icone === "ok" ? CheckCircle2 : icone === "espera" ? Clock : AlertCircle;
  const cor =
    icone === "ok"
      ? "text-status-sucesso-fg"
      : icone === "espera"
        ? "text-muted-foreground"
        : "text-destructive";
  return (
    <div className="text-center space-y-2" aria-live={textoCalado ? "off" : "polite"}>
      <Icone className={`mx-auto h-10 w-10 ${cor}`} aria-hidden="true" />
      <h1 className="text-xl font-bold">{titulo}</h1>
      {texto ? (
        <p
          className={
            destaque
              ? "rounded-md border border-status-aviso/30 bg-status-aviso-bg p-3 text-sm font-medium text-status-aviso-fg"
              : "text-sm text-muted-foreground"
          }
        >
          {texto}
        </p>
      ) : null}
    </div>
  );
}
