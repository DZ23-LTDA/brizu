/**
 * Plataforma: denúncias de perfis (1.206, migração 20261124003466). Fila agrupada por perfil, lista dos perfis
 * escondidos (volta a mostrar sem depender da denúncia) e o pedido LGPD de quem denunciou. Quem pode é o
 * banco que confere: super administração com o segundo fator.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AtoComTexto, type PedidoDeAto } from "@/components/platform/ato-com-texto";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { MOTIVOS_DA_DENUNCIA } from "@/lib/marketplace/denuncia";
import {
  bloqueiaPorPadrao,
  MINIMO_DO_TEXTO_DA_PLATAFORMA as MINIMO,
  type CursorDePerfil,
  type Denuncia,
  type FilaDeDenuncias,
  type ListaDeEscondidos,
  type PaginaDeDenuncias,
  type PerfilEscondido,
  type PerfilNaFila,
} from "@/lib/marketplace/denuncia-da-plataforma";
import { normalizarContato } from "@/lib/marketplace/indicacao";

export const Route = createFileRoute("/_authenticated/platform/denuncias")({
  component: PlatformDenunciasPage,
});

const DATA = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});
const data = (iso: string) => DATA.format(new Date(iso));

type Aba = "abertas" | "encerradas" | "escondidos";
const ABAS: Array<{ valor: Aba; rotulo: string }> = [
  { valor: "abertas", rotulo: "Abertas" },
  { valor: "encerradas", rotulo: "Encerradas" },
  { valor: "escondidos", rotulo: "Perfis escondidos" },
];

const RECUSA: Record<string, string> = {
  denuncia_indisponivel: "Esta denúncia não está mais aberta.",
  denuncia_encerrada: "Denúncia encerrada não esconde o perfil: parta de uma aberta.",
  ja_visivel: "Este perfil já está visível.",
};

const quantas = (n: number) => (n === 1 ? "1 denúncia" : `${n} denúncias`);

const avisoDoSinal = (n: number) =>
  n === 0
    ? ""
    : ` ${n === 1 ? "Há 1 horário futuro" : `Há ${n} horários futuros`} com sinal pago neste estabelecimento.`;

function PlatformDenunciasPage() {
  const [aba, setAba] = useState<Aba>("abertas");
  const [fila, setFila] = useState<PerfilNaFila[] | null>(null);
  const [escondidos, setEscondidos] = useState<PerfilEscondido[] | null>(null);
  const [proxima, setProxima] = useState<CursorDePerfil | null>(null);
  const [erro, setErro] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [pedido, setPedido] = useState<PedidoDeAto | null>(null);
  // resposta de uma aba antiga não sobrescreve a atual
  const leitura = useRef(0);

  const carregar = useCallback(
    async (depois: CursorDePerfil | null) => {
      const minha = ++leitura.current;
      setErro(false);
      setOcupado(true);
      const args = { _depois_em: depois?.em ?? null, _depois_perfil: depois?.perfil ?? null };
      const r =
        aba === "escondidos"
          ? await supabase.rpc("brizu_perfis_escondidos", args)
          : await supabase.rpc("brizu_denuncias_listar", {
              _encerradas: aba === "encerradas",
              ...args,
            });
      if (minha !== leitura.current) return;
      setOcupado(false);
      if (r.error) return setErro(true);
      if (aba === "escondidos") {
        const l = r.data as unknown as ListaDeEscondidos;
        setEscondidos((antes) => (depois ? [...(antes ?? []), ...l.perfis] : l.perfis));
        setProxima(l.proxima);
        return;
      }
      const f = r.data as unknown as FilaDeDenuncias;
      // o mesmo perfil pode repetir entre páginas (nunca é pulado): fica o que veio por último
      setFila((antes) =>
        depois
          ? [
              ...(antes ?? []).filter((a) => !f.perfis.some((p) => p.profile_id === a.profile_id)),
              ...f.perfis,
            ]
          : f.perfis,
      );
      setProxima(f.proxima);
    },
    [aba],
  );

  useEffect(() => {
    setFila(null);
    setEscondidos(null);
    setProxima(null);
    void carregar(null);
  }, [carregar]);

  async function executar(
    chamada: () => PromiseLike<{ data: unknown; error: unknown }>,
    feito: string,
  ) {
    setOcupado(true);
    const r = await chamada();
    const resposta = r.data as { ok?: boolean; erro?: string } | null;
    if (r.error) toast.error("Não foi possível concluir. Tente de novo.");
    else if (resposta?.ok !== true) toast.error(RECUSA[resposta?.erro ?? ""] ?? "Nada mudou.");
    else toast.success(feito);
    await carregar(null);
  }

  function agir(
    d: Denuncia,
    ato: "pedir_correcao" | "encerrar_procedente" | "encerrar_improcedente",
  ) {
    const pedirCorrecao = ato === "pedir_correcao";
    setPedido({
      titulo: pedirCorrecao
        ? "Pedir correção"
        : ato === "encerrar_procedente"
          ? "Encerrar como procedente"
          : "Encerrar como improcedente",
      explicacao: pedirCorrecao
        ? "O estabelecimento lê este texto no painel. Não escreva nada sobre quem denunciou."
        : "A denúncia sai da fila. O contato é apagado em 90 dias e o resto em 12 meses.",
      acao: pedirCorrecao ? "Pedir correção" : "Encerrar",
      rotuloDoTexto: pedirCorrecao ? "O que corrigir" : "Anotação interna",
      minimo: pedirCorrecao ? MINIMO : 0,
      confirmar: (texto) =>
        void executar(
          () =>
            supabase.rpc("brizu_denuncia_agir", {
              _denuncia_id: d.id,
              _ato: ato,
              _texto: texto || null,
            }),
          pedirCorrecao ? "Correção pedida." : "Denúncia encerrada.",
        ),
    });
  }

  function esconder(p: PerfilNaFila, d: Denuncia) {
    setPedido({
      titulo: `Esconder ${p.estabelecimento ?? p.slug}`,
      explicacao: `O perfil sai da vitrine, da busca e da própria página. O estabelecimento lê o texto abaixo.${avisoDoSinal(p.horarios_com_sinal)}`,
      acao: "Esconder o perfil",
      rotuloDoTexto: "O que o estabelecimento precisa corrigir",
      minimo: MINIMO,
      destrutivo: true,
      bloqueioInicial: bloqueiaPorPadrao(d.motivo),
      confirmar: (texto, bloquear) =>
        void executar(
          () =>
            supabase.rpc("brizu_perfil_esconder", {
              _denuncia_id: d.id,
              _bloquear_agendamento: bloquear,
              _o_que_corrigir: texto,
            }),
          "Perfil escondido.",
        ),
    });
  }

  function mostrar(p: PerfilEscondido) {
    setPedido({
      titulo: `Voltar a mostrar ${p.estabelecimento ?? p.slug}`,
      explicacao: "O perfil volta à vitrine, à busca e ao agendamento pelo site.",
      acao: "Voltar a mostrar",
      rotuloDoTexto: "Por que o perfil volta",
      minimo: MINIMO,
      confirmar: (texto) =>
        void executar(
          () => supabase.rpc("brizu_perfil_mostrar", { _profile_id: p.profile_id, _motivo: texto }),
          "Perfil visível de novo.",
        ),
    });
  }

  async function maisDoPerfil(p: PerfilNaFila) {
    if (!p.proxima) return;
    const minha = leitura.current;
    setOcupado(true);
    const r = await supabase.rpc("brizu_denuncias_do_perfil", {
      _profile_id: p.profile_id,
      _encerradas: aba === "encerradas",
      _depois_em: p.proxima.em,
      _depois_id: p.proxima.id,
    });
    if (minha !== leitura.current) return;
    setOcupado(false);
    if (r.error) return void toast.error("Não foi possível carregar mais.");
    const pagina = r.data as unknown as PaginaDeDenuncias;
    setFila(
      (antes) =>
        antes?.map((x) =>
          x.profile_id === p.profile_id
            ? { ...x, denuncias: [...x.denuncias, ...pagina.denuncias], proxima: pagina.proxima }
            : x,
        ) ?? null,
    );
  }

  const itens = aba === "escondidos" ? escondidos : fila;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Denúncias de perfis</h1>
        <p className="text-sm text-muted-foreground">
          Nada some sozinho por número de denúncias. Esconder e voltar a mostrar exigem motivo e
          ficam registrados.
        </p>
      </div>

      <div role="group" aria-label="O que mostrar" className="flex flex-wrap gap-2">
        {ABAS.map((a) => (
          <Button
            key={a.valor}
            size="sm"
            className="any-pointer-coarse:min-h-11"
            variant={aba === a.valor ? "default" : "outline"}
            aria-pressed={aba === a.valor}
            disabled={ocupado}
            onClick={() => setAba(a.valor)}
          >
            {a.rotulo}
          </Button>
        ))}
      </div>

      {erro ? (
        <Card className="space-y-3 p-6" role="alert">
          <p className="text-sm text-destructive">Não foi possível carregar as denúncias.</p>
          <Button size="sm" variant="outline" onClick={() => void carregar(null)}>
            Tentar de novo
          </Button>
        </Card>
      ) : itens === null ? (
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Carregando" />
      ) : itens.length === 0 && !proxima ? (
        <Card className="p-6 text-sm text-muted-foreground">
          {aba === "escondidos" ? "Nenhum perfil escondido." : "Nenhuma denúncia aqui."}
        </Card>
      ) : aba === "escondidos" ? (
        <ul className="space-y-2">
          {escondidos?.map((p) => (
            <li key={p.profile_id}>
              <Card className="space-y-2 p-4">
                <h2 className="font-semibold [overflow-wrap:anywhere]">
                  {p.estabelecimento ?? p.slug}
                </h2>
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  /{p.slug}. {MOTIVOS_DA_DENUNCIA[p.motivo]}. Escondido em {data(p.desde)}
                  {p.por ? ` por ${p.por}` : ""}.{" "}
                  {p.bloqueia_agendamento
                    ? "Sem agendamento novo pelo site."
                    : "Segue recebendo agendamento por quem tem o link."}
                  {avisoDoSinal(p.horarios_com_sinal)}
                </p>
                <p className="text-sm [overflow-wrap:anywhere]">{p.o_que_corrigir}</p>
                <Button
                  size="sm"
                  variant="outline"
                  className="any-pointer-coarse:min-h-11"
                  disabled={ocupado}
                  onClick={() => mostrar(p)}
                >
                  Voltar a mostrar
                </Button>
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="space-y-3">
          {fila?.map((p) => (
            <li key={p.profile_id}>
              <Card className="space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-semibold [overflow-wrap:anywhere]">
                    {p.estabelecimento ?? p.slug}
                  </h2>
                  <Badge variant="secondary">{quantas(p.total)}</Badge>
                  {p.escondido ? <Badge variant="destructive">Escondido</Badge> : null}
                </div>
                <ul className="space-y-3">
                  {p.denuncias.map((d) => (
                    <li key={d.id} className="space-y-2 border-t border-border pt-3 text-sm">
                      <p className="font-medium">
                        {MOTIVOS_DA_DENUNCIA[d.motivo]}
                        <span className="font-normal text-muted-foreground">
                          , em {data(d.criada_em)}
                          {d.situacao === "aguardando_correcao" ? ", aguardando correção" : ""}
                          {d.desfecho ? `, encerrada como ${d.desfecho}` : ""}
                        </span>
                      </p>
                      {d.texto ? <p className="[overflow-wrap:anywhere]">{d.texto}</p> : null}
                      {d.contato ? (
                        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                          Contato: {d.contato}
                          {d.contato_apaga_em ? `, apagado em ${data(d.contato_apaga_em)}` : ""}
                        </p>
                      ) : null}
                      {d.atos.map((a, i) => (
                        <p
                          key={i}
                          className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
                        >
                          {data(a.feito_em)}
                          {a.por ? `, ${a.por}` : ""}: {a.ato.replaceAll("_", " ")}
                          {a.texto ? `, “${a.texto}”` : ""}
                        </p>
                      ))}
                      {d.situacao !== "encerrada" ? (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            className="any-pointer-coarse:min-h-11"
                            disabled={ocupado}
                            onClick={() => agir(d, "pedir_correcao")}
                          >
                            Pedir correção
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="any-pointer-coarse:min-h-11"
                            disabled={ocupado}
                            onClick={() => agir(d, "encerrar_procedente")}
                          >
                            Procedente
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="any-pointer-coarse:min-h-11"
                            disabled={ocupado}
                            onClick={() => agir(d, "encerrar_improcedente")}
                          >
                            Improcedente
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive any-pointer-coarse:min-h-11"
                            disabled={ocupado}
                            onClick={() => esconder(p, d)}
                          >
                            Esconder perfil
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {p.proxima ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={ocupado}
                    onClick={() => void maisDoPerfil(p)}
                  >
                    Mais denúncias deste perfil
                  </Button>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}

      {proxima && !erro ? (
        <Button
          size="sm"
          variant="outline"
          disabled={ocupado}
          onClick={() => void carregar(proxima)}
        >
          Carregar mais perfis
        </Button>
      ) : null}

      <PedidoDeQuemDenunciou />
      <AtoComTexto pedido={pedido} fechar={() => setPedido(null)} />
    </div>
  );
}

/** LGPD: quem denunciou pede os próprios dados; acha pelo contato e apaga o contato e o texto. */
function PedidoDeQuemDenunciou() {
  const [contato, setContato] = useState("");
  // o resultado guarda o contato consultado: apagar vale para o que está na tela, não para o que foi digitado depois
  const [achadas, setAchadas] = useState<{
    contato: string;
    linhas: Array<{ perfil: string; criada_em: string }>;
  } | null>(null);
  const consulta = useRef(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [confirmarApagar, setConfirmarApagar] = useState(false);

  async function chamar(apagar: boolean, procurado: string) {
    const n = normalizarContato(procurado);
    if (!n.ok || !n.contato) return setAviso("Escreva um e-mail ou um WhatsApp com DDD.");
    setAviso(null);
    setOcupado(true);
    const minha = ++consulta.current;
    const r = await supabase.rpc("lgpd_denuncias_do_contato", {
      _contato: n.contato,
      _apagar: apagar,
    });
    setOcupado(false);
    // o campo mudou enquanto a resposta vinha: ela não vale mais
    if (minha !== consulta.current) return;
    if (r.error) {
      // o erro de apagar aparece na própria confirmação, que continua aberta
      if (apagar) throw new ErroComMensagemPronta("Não foi possível apagar. Tente de novo.");
      return setAviso("Não foi possível consultar. Tente de novo.");
    }
    const linhas = r.data as unknown as Array<{ perfil: string; criada_em: string }>;
    setAchadas(apagar ? null : { contato: n.contato, linhas });
    if (apagar) setAviso(`Contato e texto apagados de ${quantas(linhas.length)}.`);
  }

  function aoBuscar(e: FormEvent) {
    e.preventDefault();
    void chamar(false, contato);
  }

  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-semibold">Pedido LGPD de quem denunciou</h2>
      <form onSubmit={aoBuscar} noValidate className="flex flex-wrap items-end gap-2">
        <div className="grid min-w-0 flex-1 gap-1">
          <Label htmlFor="contato-do-denunciante">E-mail ou WhatsApp que a pessoa deixou</Label>
          <Input
            id="contato-do-denunciante"
            value={contato}
            maxLength={120}
            onChange={(e) => {
              setContato(e.target.value);
              consulta.current += 1;
              setAchadas(null);
            }}
          />
        </div>
        <Button type="submit" variant="outline" disabled={ocupado}>
          Buscar
        </Button>
      </form>
      {aviso ? (
        <p role="status" className="text-sm">
          {aviso}
        </p>
      ) : null}
      {achadas ? (
        achadas.linhas.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            Nenhuma denúncia com este contato.
          </p>
        ) : (
          <div className="space-y-2 text-sm">
            <ul>
              {achadas.linhas.map((a) => (
                <li key={a.perfil + a.criada_em}>
                  /{a.perfil}, em {data(a.criada_em)}
                </li>
              ))}
            </ul>
            <Button
              variant="destructive"
              size="sm"
              disabled={ocupado}
              onClick={() => setConfirmarApagar(true)}
            >
              Apagar o contato e o texto
            </Button>
          </div>
        )
      ) : null}
      {achadas ? (
        <ConfirmarAcao
          aberto={confirmarApagar}
          onFechar={() => setConfirmarApagar(false)}
          titulo="Apagar o contato e o texto?"
          descricao={`Apaga o contato e o texto de ${quantas(achadas.linhas.length)} de ${achadas.contato}. Não há como desfazer.`}
          rotuloConfirmar="Apagar"
          onConfirmar={() => chamar(true, achadas.contato)}
        />
      ) : null}
    </Card>
  );
}
