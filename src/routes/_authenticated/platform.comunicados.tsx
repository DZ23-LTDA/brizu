/**
 * Plataforma: comunicados aos estabelecimentos (3469). Escrever, ver como fica, publicar, mudar o fim e encerrar. Publicado
 * não muda de texto: encerra e publica outro.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  FormularioDoComunicado,
  PreviaDoComunicado,
} from "@/components/comunicados/formulario-do-comunicado";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { quandoDoComunicado, ROTULO_DO_TIPO } from "@/lib/comum/comunicado";
import { formatQuando } from "@/lib/comum/datetime";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { campoParaInstante, instanteParaCampo } from "@/lib/loja/data-e-hora-do-campo";
import {
  CAMPOS_VAZIOS,
  camposDoRascunho,
  lerFormulario,
  previsaoDosEmails,
  publicoDoComunicado,
  textoDoPublico,
  type AlcanceDoComunicado,
  type ComunicadoDaPlataforma,
  type EmailsNaFila,
  type EntradaDoComunicado,
  type ErrosDoComunicado,
} from "@/lib/plataforma/comunicado-formulario";
import {
  platformAlcanceDoComunicado,
  platformApagarRascunhoDeComunicado,
  platformEncerrarComunicado,
  platformGuardarComunicado,
  platformListarComunicados,
  platformMudarFimDoComunicado,
  platformPublicarComunicado,
  platformQuemLeuComunicado,
} from "@/lib/plataforma/comunicados.functions";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/platform/comunicados")({
  component: PlatformComunicadosPage,
});

const SITUACAO: Record<ComunicadoDaPlataforma["situacao"], string> = {
  rascunho: "Rascunho",
  agendado: "Agendado",
  no_ar: "No ar",
  encerrado: "Encerrado",
};

const numero = new Intl.NumberFormat("pt-BR");
const contar = (n: number, um: string, varios: string) =>
  `${numero.format(n)} ${n === 1 ? um : varios}`;

type Publicacao = {
  entrada: EntradaDoComunicado;
  alcance: AlcanceDoComunicado;
  /** quando o último e-mail sai */
  previsao: Date;
};

/** O que vai acontecer ao publicar, com os números de agora. */
function textoDoAlcance({ entrada, alcance, previsao }: Publicacao): string {
  const onde = `Aparece no painel de ${contar(alcance.estabelecimentos, "estabelecimento", "estabelecimentos")}.`;
  if (!entrada.porEmail) return `${onde} Não vai por e-mail.`;
  if (alcance.emails === 0) return `${onde} Ninguém tem e-mail confirmado: nada sai por e-mail.`;
  const ate = `até ${formatQuando(previsao, FUSO_PLATAFORMA)}, no horário de Brasília, se o envio não atrasar`;
  return alcance.emails === 1
    ? `${onde} É 1 e-mail. Ele sai ${ate}.`
    : `${onde} São ${numero.format(alcance.emails)} e-mails. Todos saem ${ate}.`;
}

/** O e-mail que chegaria depois do começo. Não impede de publicar. */
function avisoDeAtraso({ entrada, alcance, previsao }: Publicacao): string | null {
  if (!entrada.porEmail || alcance.emails === 0) return null;
  if (previsao.getTime() <= Date.parse(entrada.comecaEm)) return null;
  return `Atenção: começa em ${formatQuando(entrada.comecaEm, FUSO_PLATAFORMA)}, antes de todos os e-mails saírem. Parte das pessoas pode receber o e-mail depois do começo. O aviso no painel não depende do e-mail.`;
}

type Pergunta =
  | ({ acao: "publicar"; id: string } & Publicacao)
  | { acao: "encerrar" | "apagar"; c: ComunicadoDaPlataforma }
  /** o formulário tem texto que não foi salvo; `c` é o rascunho a abrir, ou nulo para começar outro */
  | { acao: "descartar"; c: ComunicadoDaPlataforma | null };

function textoDaPergunta(p: Pergunta | null): {
  titulo: string;
  descricao: string;
  atencao?: string | null;
  botao: string;
} {
  switch (p?.acao) {
    case "publicar":
      return {
        titulo: `Publicar “${p.entrada.titulo}”?`,
        descricao: `${textoDoAlcance(p)} Depois de publicado, o texto não muda mais.`,
        atencao: avisoDeAtraso(p),
        botao: "Publicar",
      };
    case "encerrar":
      return {
        titulo: `Encerrar “${p.c.titulo}”?`,
        descricao:
          "Ele sai do painel, e o e-mail que ainda não saiu não sai mais. Não dá para voltar atrás: para avisar de novo, publique outro.",
        botao: "Encerrar",
      };
    case "apagar":
      return {
        titulo: `Apagar o rascunho “${p.c.titulo}”?`,
        descricao: "O rascunho é apagado de vez. Ninguém chegou a receber.",
        botao: "Apagar",
      };
    case "descartar":
      return {
        titulo: "Descartar o que você escreveu?",
        descricao: "O formulário tem mudanças que não foram salvas.",
        botao: "Descartar",
      };
    default:
      return { titulo: "", descricao: "", botao: "" };
  }
}

function PlatformComunicadosPage() {
  const listar = useServerFn(platformListarComunicados);
  const alcance = useServerFn(platformAlcanceDoComunicado);
  const guardar = useServerFn(platformGuardarComunicado);
  const publicar = useServerFn(platformPublicarComunicado);
  const encerrar = useServerFn(platformEncerrarComunicado);
  const apagar = useServerFn(platformApagarRascunhoDeComunicado);

  const [lista, setLista] = useState<ComunicadoDaPlataforma[] | null>(null);
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);
  const [campos, setCampos] = useState(CAMPOS_VAZIOS);
  // como o formulário estava ao abrir ou salvar: o que difere disso ainda não foi salvo
  const [salvos, setSalvos] = useState(CAMPOS_VAZIOS);
  const [rascunho, setRascunho] = useState<string | null>(null);
  const [erros, setErros] = useState<ErrosDoComunicado>({});
  const [semOferta, setSemOferta] = useState(false);
  const [falha, setFalha] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<"guardar" | "publicar" | null>(null);
  const [pergunta, setPergunta] = useState<Pergunta | null>(null);
  const formulario = useRef<HTMLHeadingElement>(null);

  const carregar = useCallback(async () => {
    try {
      setLista(await listar());
      setErroLeitura(null);
    } catch (e) {
      setErroLeitura(mensagemDeErroParaTela(e, "Não foi possível carregar os comunicados."));
    }
  }, [listar]);
  useEffect(() => void carregar(), [carregar]);

  function limpar() {
    setCampos(CAMPOS_VAZIOS);
    setSalvos(CAMPOS_VAZIOS);
    setRascunho(null);
    setErros({});
    setSemOferta(false);
    setFalha(null);
  }

  /** Os e-mails que ainda vão sair, lidos agora. O que não entrou na fila ainda não tem contagem: vale o alcance dele. */
  async function lerFila(): Promise<EmailsNaFila[]> {
    const vaoSair = (await listar()).filter(
      (c) => c.por_email && (c.situacao === "no_ar" || c.situacao === "agendado"),
    );
    return Promise.all(
      vaoSair.map(async (c) => {
        const { pendentes, enviados, desistidos } = c.emails;
        const naFila = pendentes + enviados + desistidos > 0;
        const publico = publicoDoComunicado.parse({ tipo: c.publico, alvo: c.alvo });
        return {
          tipo: c.tipo,
          emails: naFila ? pendentes : (await alcance({ data: publico })).emails,
          desde: c.aparece_em ? Date.parse(c.aparece_em) : 0,
        };
      }),
    );
  }

  async function salvar(depois: "guardar" | "publicar") {
    const lido = lerFormulario(campos, rascunho);
    if ("erros" in lido) {
      setErros(lido.erros);
      setFalha("Confira os campos marcados.");
      return;
    }
    setErros({});
    if (depois === "publicar" && campos.tipo === "novidade" && !semOferta) {
      setFalha(
        "Para publicar uma novidade, confirme que ela não oferece plano, desconto nem venda.",
      );
      return;
    }
    setFalha(null);
    setOcupado(depois);
    try {
      const { id } = await guardar({ data: lido.entrada });
      setRascunho(id);
      setSalvos(campos);
      if (depois === "publicar") {
        const { tipo, apareceEm, publico } = lido.entrada;
        const [quantos, outros] = await Promise.all([alcance({ data: publico }), lerFila()]);
        const agora = Date.now();
        const desde = apareceEm ? Date.parse(apareceEm) : agora;
        setPergunta({
          acao: "publicar",
          id,
          entrada: lido.entrada,
          alcance: quantos,
          previsao: previsaoDosEmails({ tipo, emails: quantos.emails, desde }, outros, agora),
        });
      } else {
        toast.success("Rascunho salvo.");
      }
      await carregar();
    } catch (e) {
      setFalha(mensagemDeErroParaTela(e));
    } finally {
      setOcupado(null);
    }
  }

  function abrirNoFormulario(c: ComunicadoDaPlataforma | null) {
    limpar();
    if (c) {
      setCampos(camposDoRascunho(c));
      setSalvos(camposDoRascunho(c));
      setRascunho(c.id);
    }
    formulario.current?.focus();
  }

  function trocarFormulario(c: ComunicadoDaPlataforma | null) {
    if (JSON.stringify(campos) === JSON.stringify(salvos)) abrirNoFormulario(c);
    else setPergunta({ acao: "descartar", c });
  }

  async function confirmar(p: Pergunta) {
    if (p.acao === "descartar") {
      abrirNoFormulario(p.c);
      return;
    }
    if (p.acao === "publicar") {
      await publicar({ data: { id: p.id, semOferta } });
      limpar();
      toast.success("Comunicado publicado.");
    } else if (p.acao === "encerrar") {
      await encerrar({ data: { id: p.c.id } });
      toast.success("Comunicado encerrado.");
    } else {
      await apagar({ data: { id: p.c.id } });
      if (rascunho === p.c.id) limpar();
      toast.success("Rascunho apagado.");
    }
    await carregar();
  }

  const previa = lerFormulario(campos, rascunho);
  const dialogo = textoDaPergunta(pergunta);
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold">Comunicados</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Use para avisar de parada, manutenção ou mudança no Brizu. Não use para oferta, desconto
          ou venda de plano.
        </p>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Se o servidor ou o banco estiver fora do ar, o comunicado não aparece e o e-mail não sai.
          Nesse caso, avise pelo WhatsApp e pelas redes.
        </p>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card className="space-y-4 p-4 sm:p-6">
          <h2 ref={formulario} tabIndex={-1} className="font-semibold outline-none">
            {rascunho ? "Editar rascunho" : "Novo comunicado"}
          </h2>
          {/* publica o que foi salvo: o que se digitasse durante a gravação sumiria sem aviso */}
          <fieldset disabled={ocupado !== null} className="min-w-0">
            <FormularioDoComunicado
              campos={campos}
              erros={erros}
              semOferta={semOferta}
              onMudar={setCampos}
              onSemOferta={setSemOferta}
            />
          </fieldset>
          {falha && (
            <p role="alert" className="text-sm text-destructive">
              {falha}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={ocupado !== null} onClick={() => void salvar("publicar")}>
              {ocupado === "publicar" && <Loader2 className="animate-spin" aria-hidden="true" />}
              Publicar
            </Button>
            <Button
              variant="outline"
              disabled={ocupado !== null}
              onClick={() => void salvar("guardar")}
            >
              {ocupado === "guardar" && <Loader2 className="animate-spin" aria-hidden="true" />}
              Salvar rascunho
            </Button>
            {rascunho && (
              <Button
                variant="ghost"
                disabled={ocupado !== null}
                onClick={() => trocarFormulario(null)}
              >
                Começar outro
              </Button>
            )}
          </div>
        </Card>
        <section aria-labelledby="previa-do-comunicado" className="space-y-3">
          <h2 id="previa-do-comunicado" className="font-semibold">
            Como fica
          </h2>
          {"entrada" in previa ? (
            <PreviaDoComunicado entrada={previa.entrada} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Preencha o título, o texto e a hora para ver aqui como o aviso aparece.
            </p>
          )}
        </section>
      </div>

      <section aria-labelledby="lista-de-comunicados" className="space-y-3">
        <h2 id="lista-de-comunicados" className="font-semibold">
          Rascunhos e publicados
        </h2>
        {erroLeitura ? (
          <Card className="space-y-3 p-6" role="alert">
            <p className="text-sm text-destructive">{erroLeitura}</p>
            <Button size="sm" variant="outline" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          </Card>
        ) : lista === null ? (
          <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
        ) : lista.length === 0 ? (
          <Card className="p-6 text-sm text-muted-foreground">Nenhum comunicado ainda.</Card>
        ) : (
          <ul className="space-y-2">
            {lista.map((c) => (
              <li key={c.id}>
                <LinhaDoComunicado
                  c={c}
                  onEditar={() => trocarFormulario(c)}
                  onPerguntar={(acao) => setPergunta({ acao, c })}
                  onMudou={carregar}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmarAcao
        aberto={pergunta !== null}
        onFechar={() => setPergunta(null)}
        destrutiva={pergunta?.acao !== "publicar"}
        titulo={dialogo.titulo}
        descricao={
          <>
            {dialogo.descricao}
            {dialogo.atencao ? (
              <strong className="mt-3 block text-foreground">{dialogo.atencao}</strong>
            ) : null}
          </>
        }
        rotuloConfirmar={dialogo.botao}
        onConfirmar={async () => {
          if (pergunta) await confirmar(pergunta);
        }}
      />
    </div>
  );
}

function LinhaDoComunicado({
  c,
  onEditar,
  onPerguntar,
  onMudou,
}: {
  c: ComunicadoDaPlataforma;
  onEditar: () => void;
  onPerguntar: (acao: "encerrar" | "apagar") => void;
  onMudou: () => Promise<void>;
}) {
  const mudarFim = useServerFn(platformMudarFimDoComunicado);
  const quemLeu = useServerFn(platformQuemLeuComunicado);
  const [novoFim, setNovoFim] = useState<string | null>(null);
  const [leitores, setLeitores] = useState<Awaited<ReturnType<typeof quemLeu>> | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const vale = c.situacao === "no_ar" || c.situacao === "agendado";
  // passou da hora sem ninguém encerrar: é a parada que atrasou, e ainda aceita um novo fim
  const passouDaHora =
    c.situacao === "encerrado" &&
    !c.encerrado_em &&
    (c.tipo === "parada" || c.tipo === "manutencao");

  async function agir(acao: () => Promise<unknown>) {
    setErro(null);
    setOcupado(true);
    try {
      await acao();
    } catch (e) {
      setErro(mensagemDeErroParaTela(e));
    } finally {
      setOcupado(false);
    }
  }

  const { pendentes, enviados, desistidos } = c.emails;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="break-words font-medium">
            {ROTULO_DO_TIPO[c.tipo]}: {c.titulo}
          </p>
          <p className="text-sm text-muted-foreground">
            {textoDoPublico(c)}
            {c.mostrar_ao_cliente ? ", e aos clientes" : ""}.{" "}
            {quandoDoComunicado(c, FUSO_PLATAFORMA) ??
              `De ${formatQuando(c.comeca_em, FUSO_PLATAFORMA)} até ${formatQuando(c.termina_em!, FUSO_PLATAFORMA)}.`}
          </p>
          {c.situacao === "agendado" && c.aparece_em && (
            <p className="text-sm">
              Aparece a partir de {formatQuando(c.aparece_em, FUSO_PLATAFORMA)}.
            </p>
          )}
          {c.situacao !== "rascunho" && c.por_email && (
            <p className="text-sm text-muted-foreground">
              E-mails: {numero.format(enviados)} enviados, {numero.format(pendentes)} na fila
              {desistidos > 0 ? `, ${numero.format(desistidos)} não enviados` : ""}.
            </p>
          )}
          {c.tipo === "contrato" && c.situacao !== "rascunho" && (
            <p className="text-sm text-muted-foreground">
              {contar(c.leram, "pessoa tocou", "pessoas tocaram")} em “Li”.
            </p>
          )}
        </div>
        <Badge variant={c.situacao === "no_ar" ? "default" : "secondary"}>
          {SITUACAO[c.situacao]}
        </Badge>
      </div>
      <div className="flex flex-wrap gap-2">
        {c.situacao === "rascunho" && (
          <>
            <Button size="sm" variant="outline" onClick={onEditar}>
              Editar
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onPerguntar("apagar")}>
              Apagar
            </Button>
          </>
        )}
        {(vale || passouDaHora) && c.termina_em && novoFim === null && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setNovoFim(instanteParaCampo(c.termina_em!, FUSO_PLATAFORMA))}
          >
            Mudar o fim
          </Button>
        )}
        {vale && (
          <Button size="sm" variant="ghost" onClick={() => onPerguntar("encerrar")}>
            Encerrar
          </Button>
        )}
        {c.tipo === "contrato" && c.leram > 0 && !leitores && (
          <Button
            size="sm"
            variant="ghost"
            disabled={ocupado}
            onClick={() =>
              void agir(async () => setLeitores(await quemLeu({ data: { id: c.id } })))
            }
          >
            Ver quem leu
          </Button>
        )}
      </div>
      {novoFim !== null && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor={`fim-${c.id}`}>Novo fim, no horário de Brasília</Label>
            <Input
              id={`fim-${c.id}`}
              type="datetime-local"
              value={novoFim}
              onChange={(e) => setNovoFim(e.target.value)}
            />
          </div>
          <Button
            size="sm"
            disabled={ocupado || !novoFim}
            onClick={() =>
              void agir(async () => {
                await mudarFim({
                  data: { id: c.id, terminaEm: campoParaInstante(novoFim, FUSO_PLATAFORMA) },
                });
                setNovoFim(null);
                toast.success("Fim alterado. Quem já recebeu o e-mail não recebe outro.");
                await onMudou();
              })
            }
          >
            Salvar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNovoFim(null)}>
            Cancelar
          </Button>
        </div>
      )}
      {leitores && (
        <ul className="space-y-1 text-sm">
          {leitores.map((l) => (
            <li key={l.email} className="break-words">
              {l.email} ({l.estabelecimentos.join(", ") || "sem estabelecimento hoje"}), em{" "}
              {formatQuando(l.lido_em, FUSO_PLATAFORMA)}
            </li>
          ))}
        </ul>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </Card>
  );
}
