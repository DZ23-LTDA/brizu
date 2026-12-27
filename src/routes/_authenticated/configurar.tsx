import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import {
  CalendarClock,
  Camera,
  Check,
  Copy,
  Loader2,
  PartyPopper,
  Plus,
  Scissors,
  Share2,
  Trash2,
  Users,
} from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useUserContexts } from "@/hooks/use-contexts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { FusoDaLoja } from "@/components/admin/fuso-da-loja";
import { EvolutionConnector } from "@/components/admin/EvolutionConnector";
import {
  MODELOS_EXPEDIENTE,
  type ModeloExpedienteId,
} from "@/lib/agenda/expediente/expediente-modelos";
import { sugestoesParaRamos, type ServicoSugerido } from "@/lib/loja/servicos-sugeridos";
import { ramosDaEmpresa } from "@/lib/loja/ramos";
import { googleCalendarApi } from "@/lib/contracts/google-calendar.contract";
import { buildPublicProfileUrl } from "@/lib/infra/public-url";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import { extensaoDaFoto } from "@/lib/loja/fotos-assistente";
import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";
import { getOnboardingState } from "@/lib/loja/onboarding.functions";
import {
  aplicarModeloExpediente,
  criarServicosIniciais,
  ligarAgendamentoOnline,
  montarEquipeInicial,
  textoDoErroDoAssistente,
} from "@/lib/loja/configurar-loja.functions";
import { LogoMarca, IconeWhatsApp, IconeGoogle } from "@/components/logo-marca";
import { SinalViaPix } from "@/components/pagamentos/sinal-via-pix";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { AVISO_FORMATO_REAIS, centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { CampoDeReais } from "@/components/campo-de-reais";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { RamosDaTelaProvider, useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * Assistente "Configure sua loja": depois de criar a empresa (/comecar), o
 * dono passa por 6 passos curtos e sai com a loja recebendo agendamentos.
 * Cada passo grava na hora (o assistente pode ser fechado e retomado) e tudo
 * pode ser ajustado depois no painel.
 */
export const Route = createFileRoute("/_authenticated/configurar")({
  ssr: false,
  // Volta do Google (state assinado no servidor): /configurar?passo=google&gcal=ok|error
  validateSearch: (s: Record<string, unknown>) => ({
    passo: s.passo === "google" ? ("google" as const) : undefined,
    gcal: s.gcal === "ok" || s.gcal === "error" ? (s.gcal as "ok" | "error") : undefined,
  }),
  head: () => ({ meta: [{ title: "Configure seu estabelecimento | Brizu" }] }),
  component: ConfigurarPage,
});

const PASSOS = [
  { id: "horario", titulo: "Horário", icone: CalendarClock },
  { id: "servicos", titulo: "Serviços", icone: Scissors },
  { id: "equipe", titulo: "Quem atende", icone: Users },
  { id: "fotos", titulo: "Contato e fotos", icone: Camera },
  { id: "google", titulo: "Google", icone: IconeGoogle },
  { id: "whatsapp", titulo: "WhatsApp", icone: IconeWhatsApp },
  { id: "pronto", titulo: "Pronto", icone: PartyPopper },
] as const;

// o preço digitado fica como TEXTO (o campo não come a vírgula enquanto se digita) e só vira
// número ao salvar, pelo mesmo leitor de dinheiro das outras telas
type ServicoEditavel = ServicoSugerido & { marcado: boolean; precoTexto: string };
/** Mesmo teto de `criarServicosIniciais` (preço até R$ 100.000,00). */
const MAX_PRECO_SERVICO_CENTAVOS = 10_000_000;

type LojaDoAssistente = {
  id: string;
  name: string;
  slug: string;
  ramos: string[] | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  codigo_ibge: number | null;
  timezone: string;
  fuso_escolhido: string | null;
  fuso_confirmado_em: string | null;
  logo_url: string | null;
  cover_url: string | null;
  whatsapp_instance_name: string | null;
  whatsapp_status: string | null;
};

function ConfigurarPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { contexts, active: activeCtx, loading: carregandoContextos } = useUserContexts();
  const busca = Route.useSearch();
  // Voltando do Google, retoma no passo do Google; senão, começa do início.
  const passoInicial = busca.passo === "google" ? PASSOS.findIndex((p) => p.id === "google") : 0;
  const [passo, setPasso] = useState(passoInicial);
  /*
   * Qual loja: a do contexto administrativo ATIVO. Sem contexto ativo de loja,
   * só escolhe sozinho se o usuário tiver UMA loja; com várias, manda escolher
   * (nunca pega "a primeira" em silêncio).
   */
  const lojasAdmin = contexts.filter((c) => c.kind === "admin" && c.shopId);
  const lojaId =
    activeCtx?.kind === "admin" && activeCtx.shopId
      ? activeCtx.shopId
      : lojasAdmin.length === 1
        ? (lojasAdmin[0].shopId ?? null)
        : null;
  const precisaEscolher = !lojaId && lojasAdmin.length > 1;

  /*
   * A loja do assistente é lida pelo id, só se o usuário for o DONO. Vale para
   * qualquer RAMO (shops.ramos); o tipo técnico é sempre o motor 'barbearia'.
   */
  const [shop, setShop] = useState<LojaDoAssistente | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!user || carregandoContextos) return;
    // Loja mudou (ou primeira carga): some com a anterior NA HORA, volta ao
    // passo 1 e mostra carregando. Nenhum passo da loja velha fica clicável.
    setShop(null);
    setPasso(passoInicial);
    if (!lojaId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    let cancelado = false;
    (async () => {
      const { data } = await supabase
        .from("shops")
        .select(
          "id, name, slug, ramos, phone, address, city, state, codigo_ibge, timezone, fuso_escolhido, fuso_confirmado_em, logo_url, cover_url, whatsapp_instance_name, whatsapp_status",
        )
        .eq("id", lojaId)
        .eq("owner_id", user.id)
        // Toda loja criada pelo Brizu usa o motor 'barbearia' (o ramo real fica
        // em shops.ramos) e a conclusão do onboarding é desse motor. Loja antiga
        // de outro tipo não entra no assistente: vai para o painel.
        .in("business_type", [...CURRENT_VERTICAL.businessTypes])
        .maybeSingle();
      if (cancelado) return;
      setShop((data as LojaDoAssistente | null) ?? null);
      setLoading(false);
    })();
    return () => {
      cancelado = true;
    };
  }, [user, carregandoContextos, lojaId, passoInicial]);

  // Só manda criar empresa quando TUDO carregou e o usuário não é dono de
  // nenhuma loja (enquanto carrega, "sem loja" é só "ainda não chegou").
  useEffect(() => {
    if (!user || carregandoContextos || loading) return;
    if (precisaEscolher) {
      navigate({ to: "/escolher-contexto", replace: true });
      return;
    }
    if (!shop) navigate({ to: lojaId ? "/admin" : "/comecar", replace: true });
  }, [user, carregandoContextos, loading, shop, lojaId, precisaEscolher, navigate]);

  // Só mostra os passos da loja que é a do contexto AGORA.
  if (loading || !shop || shop.id !== lojaId) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Carregando" />
      </div>
    );
  }

  const avancar = () => setPasso((p) => Math.min(p + 1, PASSOS.length - 1));
  const voltar = () => setPasso((p) => Math.max(p - 1, 0));
  const atual = PASSOS[passo];

  return (
    <RamosDaTelaProvider value={shop?.ramos}>
      <div className="min-h-screen bg-background px-4 py-6 sm:py-10">
        <div className="mx-auto w-full max-w-xl space-y-5">
          <header className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Passo {passo + 1} de {PASSOS.length} · {shop.name}
            </p>
            <Progress value={((passo + 1) / PASSOS.length) * 100} aria-label="Progresso" />
            <ol className="flex justify-between gap-1" aria-label="Passos">
              {PASSOS.map((p, i) => {
                const Icone = p.icone;
                const feito = i < passo;
                return (
                  <li key={p.id} className="flex flex-1 flex-col items-center gap-1 text-center">
                    <span
                      className={`flex h-8 w-8 items-center justify-center rounded-full border ${
                        i === passo
                          ? "border-primary bg-primary text-primary-foreground"
                          : feito
                            ? "border-primary text-primary"
                            : "border-border text-muted-foreground"
                      }`}
                      aria-current={i === passo ? "step" : undefined}
                    >
                      {feito ? <Check className="h-4 w-4" /> : <Icone className="h-4 w-4" />}
                    </span>
                    <span className="hidden text-xs leading-tight text-muted-foreground sm:block">
                      {p.titulo}
                    </span>
                  </li>
                );
              })}
            </ol>
          </header>

          {/* key = loja: trocar de loja com a tela aberta recria todos os passos do
            zero (nada da loja anterior vaza para a nova). */}
          <Card key={shop.id} className="p-5 sm:p-6">
            {atual.id === "horario" && (
              <div className="space-y-6">
                <FusoDaLoja
                  shopId={shop.id}
                  codigoIbge={shop.codigo_ibge}
                  emUso={shop.timezone}
                  resposta={{
                    escolhido: shop.fuso_escolhido,
                    confirmadoEm: shop.fuso_confirmado_em,
                  }}
                  onResposta={(r) =>
                    setShop((atual) =>
                      atual?.id === shop.id
                        ? {
                            ...atual,
                            fuso_escolhido: r.escolhido,
                            fuso_confirmado_em: r.confirmadoEm,
                          }
                        : atual,
                    )
                  }
                />
                <PassoHorario shopId={shop.id} onPronto={avancar} />
              </div>
            )}
            {atual.id === "servicos" && (
              <PassoServicos shopId={shop.id} ramos={shop.ramos ?? []} onPronto={avancar} />
            )}
            {atual.id === "equipe" && (
              <PassoEquipe
                shopId={shop.id}
                nomeSugerido={
                  (user?.user_metadata?.full_name as string | undefined) ||
                  (user?.user_metadata?.name as string | undefined) ||
                  ""
                }
                onPronto={avancar}
              />
            )}
            {atual.id === "fotos" && (
              <PassoFotos
                shop={shop}
                onPronto={(salvo) => {
                  // A loja da tela passa a ter o que acabou de ser gravado: voltar a
                  // este passo mostra (e regrava) os valores novos, não os antigos.
                  setShop((atual) => (atual ? { ...atual, ...salvo } : atual));
                  avancar();
                }}
              />
            )}
            {atual.id === "google" && (
              <PassoGoogle shopId={shop.id} retorno={busca.gcal} onPronto={avancar} />
            )}
            {atual.id === "whatsapp" && <PassoWhatsapp shop={shop} onPronto={avancar} />}
            {atual.id === "pronto" && <PassoPronto shopId={shop.id} slug={shop.slug} />}
          </Card>

          {passo > 0 && atual.id !== "pronto" && (
            <button
              type="button"
              onClick={voltar}
              className="text-sm text-muted-foreground hover:text-foreground"
            >
              ← Voltar
            </button>
          )}
        </div>
      </div>
    </RamosDaTelaProvider>
  );
}

/* ---------------------------------------------------------------- Horário */

function PassoHorario({ shopId, onPronto }: { shopId: string; onPronto: () => void }) {
  const aplicar = useServerFn(aplicarModeloExpediente);
  const [modelo, setModelo] = useState<ModeloExpedienteId | "manter">("seg-sab");
  const [salvando, setSalvando] = useState(false);
  /*
   * Loja que já tem horário (retomou o assistente ou ajustou em Funcionamento):
   * a opção padrão é MANTER, para um clique não apagar dias e intervalos que o
   * dono configurou. Trocar pelo modelo é escolha explícita.
   */
  const [resumoAtual, setResumoAtual] = useState<string | null>(null);
  /** Só libera "Continuar" depois de LER o horário atual com sucesso: sem
   * isso, uma falha de rede pareceria "loja sem horário" e o modelo poderia
   * substituir o que o dono configurou. */
  const [leitura, setLeitura] = useState<"carregando" | "ok" | "erro">("carregando");
  const [tentativa, setTentativa] = useState(0);
  useEffect(() => {
    let cancelado = false;
    setLeitura("carregando");
    (async () => {
      const { data, error } = await supabase
        .from("business_hours")
        .select("weekday, closed, opens_at, closes_at")
        .eq("shop_id", shopId);
      if (cancelado) return;
      if (error) {
        setLeitura("erro");
        return;
      }
      const abertos = (
        (data ?? []) as Array<{
          weekday: number;
          closed: boolean | null;
          opens_at: string | null;
          closes_at: string | null;
        }>
      ).filter((d) => !d.closed && d.opens_at && d.closes_at);
      if (abertos.length) {
        setResumoAtual(`${abertos.length} ${abertos.length === 1 ? "dia aberto" : "dias abertos"}`);
        setModelo("manter");
      } else if ((data ?? []).length) {
        // Toda loja NASCE com os 7 dias fechados (create_shop_with_owner), então
        // "tudo fechado" quase sempre é "ainda não configurou": o modelo segue
        // como sugestão, mas "manter fechada" fica disponível para quem quer.
        setResumoAtual("estabelecimento fechado todos os dias");
      }
      setLeitura("ok");
    })();
    return () => {
      cancelado = true;
    };
  }, [shopId, tentativa]);

  async function salvar() {
    if (leitura !== "ok") return;
    if (modelo === "manter") {
      onPronto();
      return;
    }
    setSalvando(true);
    try {
      await aplicar({ data: { shopId, modelo } });
      onPronto();
    } catch (e) {
      toast.error(textoDoErroDoAssistente(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="t-horario">
      <div>
        <h1 id="t-horario" className="text-xl font-semibold">
          Quando você atende?
        </h1>
        <p className="text-sm text-muted-foreground">
          Escolha o mais parecido. Dá para ajustar dia a dia depois em Funcionamento.
        </p>
      </div>
      <div className="grid gap-2" role="radiogroup" aria-label="Modelos de horário">
        {resumoAtual && (
          <button
            type="button"
            role="radio"
            aria-checked={modelo === "manter"}
            onClick={() => setModelo("manter")}
            className={`rounded-lg border p-3 text-left transition ${
              modelo === "manter"
                ? "border-primary bg-primary/5"
                : "border-border hover:bg-muted/50"
            }`}
          >
            <span className="block font-medium">Manter o horário que já tenho</span>
            <span className="block text-sm text-muted-foreground">{resumoAtual} · nada muda</span>
          </button>
        )}
        {MODELOS_EXPEDIENTE.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={modelo === m.id}
            onClick={() => setModelo(m.id)}
            className={`rounded-lg border p-3 text-left transition ${
              modelo === m.id ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"
            }`}
          >
            <span className="block font-medium">{m.nome}</span>
            <span className="block text-sm text-muted-foreground">{m.resumo}</span>
          </button>
        ))}
      </div>
      <Button className="w-full" onClick={salvar} disabled={salvando || leitura !== "ok"}>
        {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {modelo === "manter" ? "Continuar" : "Usar este horário"}
      </Button>
      {leitura === "erro" && (
        <div className="rounded-lg border border-status-aviso/40 bg-status-aviso/10 p-3 text-sm">
          <p>Não consegui ver o horário que você já tem. Para não apagar nada, tente de novo.</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            onClick={() => setTentativa((t) => t + 1)}
          >
            Tentar de novo
          </Button>
        </div>
      )}
    </section>
  );
}

/* --------------------------------------------------------------- Serviços */

function PassoServicos({
  shopId,
  ramos,
  onPronto,
}: {
  shopId: string;
  ramos: readonly string[];
  onPronto: () => void;
}) {
  const criar = useServerFn(criarServicosIniciais);
  const nomesRamos = ramosDaEmpresa(ramos)
    .map((r) => r.nome.toLowerCase())
    .join(", ");
  const [lista, setLista] = useState<ServicoEditavel[]>(() =>
    sugestoesParaRamos(ramos).map((s) => ({
      ...s,
      marcado: false,
      precoTexto: "",
    })),
  );
  const [salvando, setSalvando] = useState(false);

  const alterar = (i: number, campo: Partial<ServicoEditavel>) =>
    setLista((l) => l.map((s, j) => (j === i ? { ...s, ...campo } : s)));

  const marcados = lista.filter((s) => s.marcado && s.nome.trim().length >= 2);

  async function salvar() {
    if (!marcados.length) {
      toast.error("Marque pelo menos um serviço.");
      return;
    }
    // preço vazio não vira serviço grátis em silêncio e o ambíguo ("1,234") não vira 1,23:
    // nada é salvo até corrigir (grátis é "0,00", escrito)
    const lidos = marcados.map((s) => centavosDoCampo(s.precoTexto));
    const semPreco = marcados.find((_, i) => lidos[i] === null);
    if (semPreco) {
      toast.error(
        `Informe o preço de "${semPreco.nome.trim()}" (use 0,00 se o serviço for gratuito).`,
      );
      return;
    }
    const ilegivel = marcados.find((_, i) => Number.isNaN(lidos[i]));
    if (ilegivel) {
      toast.error(`Preço de "${ilegivel.nome.trim()}": ${AVISO_FORMATO_REAIS}`);
      return;
    }
    const precos = lidos.map((c) => c ?? 0);
    const caro = marcados.find((_, i) => precos[i] > MAX_PRECO_SERVICO_CENTAVOS);
    if (caro) {
      toast.error(
        `Preço de "${caro.nome.trim()}": no máximo R$ ${centavosParaTexto(MAX_PRECO_SERVICO_CENTAVOS)}.`,
      );
      return;
    }
    setSalvando(true);
    try {
      await criar({
        data: {
          shopId,
          servicos: marcados.map((s, i) => ({
            nome: s.nome.trim(),
            duracao: Math.max(5, Math.round(s.duracao)),
            // a RPC recebe reais; centavos inteiros / 100 é exato com 2 casas
            preco: precos[i] / 100,
          })),
        },
      });
      onPronto();
    } catch (e) {
      toast.error(textoDoErroDoAssistente(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="t-servicos">
      <div>
        <h1 id="t-servicos" className="text-xl font-semibold">
          O que você oferece?
        </h1>
        <p className="text-sm text-muted-foreground">
          {nomesRamos
            ? `Separamos serviços comuns de ${nomesRamos}. Marque os seus, informe o preço e ajuste o tempo.`
            : "Adicione seus serviços com preço e tempo."}
        </p>
      </div>
      <ul className="space-y-2">
        {lista.map((s, i) => (
          <li
            key={i}
            className={`rounded-lg border p-3 ${s.marcado ? "border-primary/60" : "border-border"}`}
          >
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                className="h-5 w-5 accent-[var(--primary)]"
                checked={s.marcado}
                onChange={(e) => alterar(i, { marcado: e.target.checked })}
                aria-label={`Oferecer ${s.nome || "serviço"}`}
              />
              <Input
                value={s.nome}
                onChange={(e) => alterar(i, { nome: e.target.value, marcado: true })}
                placeholder="Nome do serviço"
                aria-label="Nome do serviço"
                className="h-9"
              />
            </label>
            {s.marcado && (
              <div className="mt-2 grid grid-cols-2 gap-2 pl-8">
                <div>
                  <Label className="text-xs" htmlFor={`preco-${i}`}>
                    Preço (R$)
                  </Label>
                  <CampoDeReais
                    id={`preco-${i}`}
                    value={s.precoTexto}
                    onValueChange={(texto) => alterar(i, { precoTexto: texto })}
                    maxCentavos={MAX_PRECO_SERVICO_CENTAVOS}
                    className="h-9"
                  />
                </div>
                <div>
                  <Label className="text-xs" htmlFor={`tempo-${i}`}>
                    Tempo (min)
                  </Label>
                  <Input
                    id={`tempo-${i}`}
                    inputMode="numeric"
                    value={String(s.duracao)}
                    onChange={(e) => alterar(i, { duracao: Number(e.target.value) || 0 })}
                    className="h-9"
                  />
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() =>
          setLista((l) => [...l, { nome: "", duracao: 60, precoTexto: "", marcado: true }])
        }
      >
        <Plus className="mr-2 h-4 w-4" /> Adicionar outro serviço
      </Button>
      <Button className="w-full" onClick={salvar} disabled={salvando}>
        {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {marcados.length === 0
          ? "Salvar serviços"
          : `Salvar ${marcados.length} ${marcados.length === 1 ? "serviço" : "serviços"}`}
      </Button>
    </section>
  );
}

/* ----------------------------------------------------------------- Equipe */

function PassoEquipe({
  shopId,
  nomeSugerido,
  onPronto,
}: {
  shopId: string;
  nomeSugerido: string;
  onPronto: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const montar = useServerFn(montarEquipeInicial);
  const [euAtendo, setEuAtendo] = useState(true);
  const [nomeDono, setNomeDono] = useState(nomeSugerido);
  const [outros, setOutros] = useState<string[]>([]);
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    const nomesOutros = outros.map((n) => n.trim()).filter((n) => n.length >= 2);
    if (euAtendo && nomeDono.trim().length < 2) {
      toast.error(doRamo("Escreva seu nome como vai aparecer para o cliente."));
      return;
    }
    if (!euAtendo && !nomesOutros.length) {
      toast.error("Adicione pelo menos uma pessoa que atende.");
      return;
    }
    setSalvando(true);
    try {
      const r = await montar({
        data: {
          shopId,
          euAtendo,
          nomeDono: nomeDono.trim() || "Profissional",
          outros: nomesOutros,
        },
      });
      r.avisos.forEach((a) => toast.warning(a));
      onPronto();
    } catch (e) {
      toast.error(textoDoErroDoAssistente(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="t-equipe">
      <div>
        <h1 id="t-equipe" className="text-xl font-semibold">
          {doRamo("Quem atende os clientes?")}
        </h1>
        <p className="text-sm text-muted-foreground">
          Cada pessoa tem a própria agenda. Elas não precisam ter login no Brizu.
        </p>
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <Label htmlFor="eu-atendo" className="text-base">
          Eu mesmo atendo
        </Label>
        <Switch id="eu-atendo" checked={euAtendo} onCheckedChange={setEuAtendo} />
      </div>
      {euAtendo && (
        <div className="space-y-1">
          <Label htmlFor="nome-dono">{doRamo("Seu nome para os clientes")}</Label>
          <Input
            id="nome-dono"
            value={nomeDono}
            onChange={(e) => setNomeDono(e.target.value)}
            placeholder="Ex.: Ana"
          />
        </div>
      )}
      <div className="space-y-2">
        <p className="text-sm font-medium">Mais alguém?</p>
        {outros.map((n, i) => (
          <div key={i} className="flex gap-2">
            <Input
              value={n}
              onChange={(e) => setOutros((l) => l.map((x, j) => (j === i ? e.target.value : x)))}
              placeholder="Nome"
              aria-label={`Nome da pessoa ${i + 1}`}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setOutros((l) => l.filter((_, j) => j !== i))}
              aria-label="Remover"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={() => setOutros((l) => [...l, ""])}
        >
          <Plus className="mr-2 h-4 w-4" /> Adicionar pessoa
        </Button>
      </div>
      <Button className="w-full" onClick={salvar} disabled={salvando}>
        {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Continuar
      </Button>
    </section>
  );
}

/* --------------------------------------------------------- Endereço/fotos */

type LojaBasica = {
  id: string;
  slug: string;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  logo_url?: string | null;
  cover_url?: string | null;
  whatsapp_instance_name?: string | null;
  whatsapp_status?: string | null;
};

type ContatoSalvo = Pick<
  LojaDoAssistente,
  "phone" | "address" | "city" | "state" | "logo_url" | "cover_url"
>;

function PassoFotos({
  shop,
  onPronto,
}: {
  shop: LojaBasica;
  onPronto: (salvo: ContatoSalvo) => void;
}) {
  const doRamo = useTextoDoRamo();
  const [telefone, setTelefone] = useState(shop.phone ?? "");
  const [endereco, setEndereco] = useState(shop.address ?? "");
  const [cidade, setCidade] = useState(shop.city ?? "");
  const [uf, setUf] = useState(shop.state ?? "");
  const [logo, setLogo] = useState<string | null>(shop.logo_url ?? null);
  const [capa, setCapa] = useState<string | null>(shop.cover_url ?? null);
  const [enviando, setEnviando] = useState<"logo" | "cover" | null>(null);
  const [salvando, setSalvando] = useState(false);
  // Campo faltando fica escrito na tela até a próxima tentativa (o aviso
  // passageiro sumia antes de a dona ler; PLANO-BRIZU 2.3).
  const [faltando, setFaltando] = useState<{
    campo: "tel" | "end" | "cid" | "uf";
    msg: string;
  } | null>(null);
  /*
   * Fotos do assistente vão para "<loja>/assistente/". Esta tela NÃO apaga
   * nada: trocar a foto ou sair sem salvar deixa o arquivo lá, e a faxina do
   * servidor apaga o que nessa pasta não é logo/capa da loja (apagar a partir
   * do navegador abria corridas entre abas e permitia mandar caminhos
   * arbitrários). Um envio por vez (botões travados) e só a ÚLTIMA escolha
   * de cada tipo vale.
   */
  const geracao = useRef({ logo: 0, cover: 0 });

  async function enviar(file: File, tipo: "logo" | "cover") {
    if (enviando || salvando) return;
    const minha = ++geracao.current[tipo];
    setEnviando(tipo);
    try {
      const pronto = await prepareBrowserImage(file, {
        allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/avif"],
        maxInputBytes: 10 * 1024 * 1024,
        maxBytes: MEDIA_BUCKET_UPLOAD_LIMIT_BYTES["shop-assets"],
        targetBytes: 200 * 1024,
        compressToWebp: true,
      });
      const ext = extensaoDaFoto(pronto.file.type);
      const caminho = `${shop.id}/assistente/${tipo}-${crypto.randomUUID()}.${ext}`;
      const { error } = await supabase.storage
        .from("shop-assets")
        .upload(caminho, pronto.file, { upsert: false, contentType: pronto.file.type });
      if (error) throw error;
      if (minha !== geracao.current[tipo]) return; // houve escolha mais nova
      if (tipo === "logo") setLogo(caminho);
      else setCapa(caminho);
      toast.success(tipo === "logo" ? "Logo enviada" : "Foto de capa enviada");
    } catch {
      toast.error("Envie uma foto JPEG, PNG ou WebP de até 10 MB.");
    } finally {
      setEnviando(null);
    }
  }

  async function salvar() {
    if (enviando) return;
    const digitos = telefone.replace(/\D+/g, "");
    const campo =
      digitos.length < 10 || digitos.length > 13
        ? ("tel" as const)
        : endereco.trim().length < 5
          ? ("end" as const)
          : cidade.trim().length < 2
            ? ("cid" as const)
            : !/^[A-Za-z]{2}$/.test(uf.trim())
              ? ("uf" as const)
              : null;
    if (campo) {
      setFaltando({
        campo,
        msg:
          campo === "tel"
            ? "Informe o telefone ou WhatsApp do estabelecimento com DDD."
            : doRamo("Informe endereço, cidade e UF: o cliente precisa saber onde ir."),
      });
      document.getElementById(campo)?.focus();
      return;
    }
    setFaltando(null);
    setSalvando(true);
    const salvo: ContatoSalvo = {
      phone: digitos,
      address: endereco.trim(),
      city: cidade.trim(),
      state: uf.trim().toUpperCase(),
      logo_url: logo,
      cover_url: capa,
    };
    // Grava só na loja desta tela e só se o usuário ainda for o dono dela.
    const { data: gravada, error } = await supabase
      .from("shops")
      .update(salvo)
      .eq("id", shop.id)
      .select("id")
      .maybeSingle();
    if (!error && !gravada) {
      setSalvando(false);
      toast.error("Este estabelecimento não está mais disponível para você. Recarregue a página.");
      return;
    }
    setSalvando(false);
    if (error) {
      toast.error(
        error.message.includes("foto_do_assistente_expirada")
          ? "Essa foto foi enviada há muito tempo. Envie a foto de novo, por favor."
          : mensagemDeErroParaTela(error, "Não foi possível salvar. Tente de novo."),
      );
      return;
    }
    onPronto(salvo);
  }

  return (
    <section className="space-y-4" aria-labelledby="t-fotos">
      <div>
        <h1 id="t-fotos" className="text-xl font-semibold">
          Contato, endereço e fotos
        </h1>
        <p className="text-sm text-muted-foreground">
          Estabelecimentos com foto recebem mais agendamentos. Pode tirar com o celular agora.
        </p>
      </div>
      <div className="space-y-1">
        <Label htmlFor="tel">Telefone ou WhatsApp do estabelecimento (com DDD)</Label>
        <Input
          id="tel"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="(61) 99999-9999"
          value={telefone}
          aria-invalid={faltando?.campo === "tel" || undefined}
          aria-describedby={faltando?.campo === "tel" ? "fotos-faltando" : undefined}
          onChange={(e) => setTelefone(e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="end">Endereço (rua, número, bairro)</Label>
        <Input
          id="end"
          value={endereco}
          aria-invalid={faltando?.campo === "end" || undefined}
          aria-describedby={faltando?.campo === "end" ? "fotos-faltando" : undefined}
          onChange={(e) => setEndereco(e.target.value)}
        />
      </div>
      <div className="grid grid-cols-[1fr_5rem] gap-2">
        <div className="space-y-1">
          <Label htmlFor="cid">Cidade</Label>
          <Input
            id="cid"
            value={cidade}
            aria-invalid={faltando?.campo === "cid" || undefined}
            aria-describedby={faltando?.campo === "cid" ? "fotos-faltando" : undefined}
            onChange={(e) => setCidade(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="uf">UF</Label>
          <Input
            id="uf"
            value={uf}
            maxLength={2}
            aria-invalid={faltando?.campo === "uf" || undefined}
            aria-describedby={faltando?.campo === "uf" ? "fotos-faltando" : undefined}
            onChange={(e) => setUf(e.target.value)}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {(
          [
            ["logo", "Logo", logo],
            ["cover", "Foto de capa", capa],
          ] as const
        ).map(([tipo, rotulo, valor]) => (
          <label
            key={tipo}
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-4 text-center text-sm hover:bg-muted/50"
          >
            {enviando === tipo ? (
              <Loader2 className="h-6 w-6 animate-spin" />
            ) : valor ? (
              <Check className="h-6 w-6 text-primary" />
            ) : (
              <Camera className="h-6 w-6 text-muted-foreground" />
            )}
            <span>{valor ? `${rotulo} enviada` : `Enviar ${rotulo.toLowerCase()}`}</span>
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={enviando !== null || salvando}
              onChange={(e) => e.target.files?.[0] && enviar(e.target.files[0], tipo)}
            />
          </label>
        ))}
      </div>
      {faltando && (
        <p id="fotos-faltando" role="alert" className="text-sm font-medium text-destructive">
          {faltando.msg}
        </p>
      )}
      <Button className="w-full" onClick={salvar} disabled={salvando || enviando !== null}>
        {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Continuar
      </Button>
    </section>
  );
}

/* ----------------------------------------------------------------- Google */

function PassoGoogle({
  shopId,
  retorno,
  onPronto,
}: {
  shopId: string;
  retorno: "ok" | "error" | undefined;
  onPronto: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const { user } = useAuth();
  const [profissionalId, setProfissionalId] = useState<string | null | undefined>(undefined);
  const [conectado, setConectado] = useState<string | null>(null);
  const [abrindo, setAbrindo] = useState(false);

  // A agenda do Google é do PROFISSIONAL: usa o profissional ligado à conta do dono.
  useEffect(() => {
    if (!user) return;
    let cancelado = false;
    (async () => {
      const { data } = await supabase
        .from("professionals")
        .select("id")
        .eq("shop_id", shopId)
        .eq("user_id", user.id)
        .maybeSingle();
      if (cancelado) return;
      const id = (data as { id: string } | null)?.id ?? null;
      setProfissionalId(id);
      if (!id) return;
      const st = await googleCalendarApi.getStatus(id);
      if (!cancelado && st.ok && st.data.state === "CONNECTED") {
        setConectado(st.data.googleAccountEmail ?? "sua conta Google");
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [user, shopId]);

  async function conectar() {
    if (!profissionalId) return;
    setAbrindo(true);
    const r = await googleCalendarApi.connect(profissionalId, window.location.href, "assistente");
    if (!r.ok) {
      setAbrindo(false);
      toast.error(mensagemDeErroParaTela(r));
      return;
    }
    // O consentimento é na página do Google; ele devolve para este passo.
    window.location.assign(r.data.authorizationUrl);
  }

  return (
    <section className="space-y-4" aria-labelledby="t-google">
      <div>
        <h1 id="t-google" className="text-xl font-semibold">
          Agenda e contatos do Google
        </h1>
        <p className="text-sm text-muted-foreground">
          {doRamo(
            "Com um clique, cada horário marcado no Brizu aparece na sua Agenda do Google e cada cliente novo fica salvo nos seus Contatos. Nada para configurar depois.",
          )}
        </p>
      </div>

      {retorno === "error" && !conectado && (
        <p className="rounded-lg border border-status-aviso/40 bg-status-aviso/10 p-3 text-sm">
          A conexão com o Google não foi concluída. Você pode tentar de novo ou fazer depois.
        </p>
      )}

      {profissionalId === undefined ? (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Carregando" />
      ) : profissionalId === null ? (
        <p className="text-sm text-muted-foreground">
          A agenda do Google é ligada a quem atende. Como você não marcou &quot;Eu mesmo
          atendo&quot;, cada profissional conecta a própria agenda depois, em Profissionais.
        </p>
      ) : conectado ? (
        <p className="flex items-center gap-2 rounded-lg border border-primary/50 bg-primary/5 p-3 text-sm">
          <Check className="h-4 w-4 text-primary" aria-hidden="true" /> Conectado: {conectado}
        </p>
      ) : (
        <Button className="w-full" onClick={conectar} disabled={abrindo}>
          {abrindo ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <LogoMarca marca="google" className="mr-2" />
          )}
          Conectar com Google
        </Button>
      )}

      <div className="grid gap-2">
        {(conectado || profissionalId === null) && (
          <Button className="w-full" onClick={onPronto}>
            Continuar
          </Button>
        )}
        {!conectado && profissionalId !== null && (
          <button
            type="button"
            onClick={onPronto}
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            Fazer depois
          </button>
        )}
      </div>
    </section>
  );
}

/* --------------------------------------------------------------- WhatsApp */

function PassoWhatsapp({ shop, onPronto }: { shop: LojaBasica; onPronto: () => void }) {
  const doRamo = useTextoDoRamo();
  return (
    <section className="space-y-4" aria-labelledby="t-whats">
      <div>
        <h1 id="t-whats" className="text-xl font-semibold">
          Conecte seu WhatsApp
        </h1>
        <p className="text-sm text-muted-foreground">
          {doRamo(
            "Assim o Brizu confirma os horários e lembra seus clientes, e a assistente responde quem quiser agendar pelo WhatsApp. No celular: WhatsApp → Aparelhos conectados → Conectar um aparelho, e aponte para o código.",
          )}
        </p>
      </div>
      <EvolutionConnector
        shopId={shop.id}
        canManage
        shopData={{
          slug: shop.slug,
          whatsapp_instance_name: shop.whatsapp_instance_name,
          whatsapp_status: shop.whatsapp_status,
        }}
      />
      <div className="grid gap-2">
        <Button className="w-full" onClick={onPronto}>
          Continuar
        </Button>
        <button
          type="button"
          onClick={onPronto}
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          Fazer depois
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ Pronto */

const ROTULO_PENDENCIA: Record<string, { rotulo: string; to: string }> = {
  no_valid_schedule: { rotulo: "Horário de funcionamento", to: "/admin/funcionamento" },
  no_public_active_service: { rotulo: "Um serviço ativo", to: "/admin/servicos" },
  no_active_professional: { rotulo: "Alguém que atende", to: "/admin/profissionais" },
  no_bookable_service_professional: {
    rotulo: "Serviço ligado a quem atende",
    to: "/admin/profissionais",
  },
  no_location: { rotulo: "Endereço do estabelecimento", to: "/admin/configuracoes" },
  invalid_slug: { rotulo: "Link do estabelecimento", to: "/admin/configuracoes" },
  bookings_disabled: { rotulo: "Agendamento online ligado", to: "/admin/configuracoes" },
  plan_not_active: { rotulo: "Plano ativo", to: "/admin/assinaturas" },
  business_contact_incomplete: {
    rotulo: "Telefone, endereço, cidade e UF do estabelecimento",
    to: "/admin/configuracoes",
  },
  no_bookable_service_assignment: {
    rotulo: "Serviço ligado a quem atende",
    to: "/admin/profissionais",
  },
};

function PassoPronto({ shopId, slug }: { shopId: string; slug: string }) {
  const doRamo = useTextoDoRamo();
  const navigate = useNavigate();
  const ligar = useServerFn(ligarAgendamentoOnline);
  const estado = useServerFn(getOnboardingState);
  const [carregando, setCarregando] = useState(true);
  const [faltando, setFaltando] = useState<string[]>([]);
  /** Só vira true com resposta POSITIVA do servidor (loja publicada de verdade). */
  const [publicado, setPublicado] = useState(false);
  const [erroPublicar, setErroPublicar] = useState(false);
  const url = useMemo(() => buildPublicProfileUrl(slug), [slug]);

  /**
   * Publica e confere. O servidor publica E conclui o onboarding numa só
   * transação (brizu_assistente_publicar): não existe "no ar sem concluir".
   * Qualquer falha (rede, banco) deixa a tela em "não publicado" com botão de
   * tentar de novo: nunca mostra "no ar" sem certeza.
   */
  const publicar = useCallback(
    async (cancelado: () => boolean) => {
      setErroPublicar(false);
      try {
        const r = await ligar({ data: { shopId } });
        if (cancelado()) return;
        if (!r.ligado) {
          setPublicado(false);
          setFaltando(r.faltando);
          return;
        }
        const e = await estado({ data: { shopId } });
        if (cancelado()) return;
        setFaltando(e.missing ?? []);
        setPublicado(Boolean(e.ready));
      } catch {
        if (!cancelado()) {
          setPublicado(false);
          setErroPublicar(true);
        }
      }
    },
    [ligar, estado, shopId],
  );

  useEffect(() => {
    let cancelado = false;
    void publicar(() => cancelado).finally(() => {
      if (!cancelado) setCarregando(false);
    });
    return () => {
      cancelado = true;
    };
  }, [publicar]);

  async function tentarPublicarDeNovo() {
    setCarregando(true);
    await publicar(() => false);
    setCarregando(false);
  }

  const mensagem = `Agora você pode agendar comigo pelo Brizu: ${url}`;

  async function copiar() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copiado");
    } catch {
      toast.error("Não deu para copiar. Segure o dedo no link para copiar.");
    }
  }

  async function compartilhar() {
    if (navigator.share) {
      try {
        await navigator.share({ title: "Agende comigo", text: mensagem, url });
        return;
      } catch {
        // cancelado pelo usuário: nada a fazer
      }
    } else {
      await copiar();
    }
  }

  if (carregando) {
    return (
      <div className="flex flex-col items-center gap-3 py-8">
        <Loader2 className="h-6 w-6 animate-spin" />
        <p className="text-sm text-muted-foreground">Ligando sua página de agendamento…</p>
      </div>
    );
  }

  const pronta = publicado && faltando.length === 0;

  return (
    <section className="space-y-5 text-center" aria-labelledby="t-pronto">
      <div className="space-y-1">
        <PartyPopper className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
        <h1 id="t-pronto" className="text-xl font-semibold">
          {pronta
            ? "Seu estabelecimento está no ar!"
            : erroPublicar
              ? "Não consegui publicar agora"
              : "Quase lá"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {pronta
            ? doRamo(
                "Divulgue o link ou o QR code: o cliente escolhe o serviço, o horário e pronto.",
              )
            : erroPublicar
              ? "A conexão falhou. Sua configuração está salva; tente publicar de novo."
              : doRamo("Falta pouco para o cliente conseguir agendar:")}
        </p>
      </div>

      {!pronta && (
        <ul className="space-y-2 text-left">
          {faltando.map((m) => {
            const item = ROTULO_PENDENCIA[m];
            return (
              <li key={m} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <span className="text-sm">{item?.rotulo ?? m}</span>
                {item && (
                  <Button size="sm" variant="outline" onClick={() => navigate({ to: item.to })}>
                    Resolver
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {erroPublicar && (
        <Button className="w-full" onClick={tentarPublicarDeNovo}>
          Tentar publicar de novo
        </Button>
      )}

      {/* Link e QR só quando a loja está no ar: antes disso o link não agenda. */}
      {pronta && (
        <>
          <div className="mx-auto w-fit rounded-xl bg-white p-3">
            <QRCodeSVG value={url} size={180} aria-label="QR code da sua página" />
          </div>
          <p className="break-all text-sm font-medium">{url}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={copiar}>
              <Copy className="mr-2 h-4 w-4" /> Copiar link
            </Button>
            <Button variant="outline" onClick={compartilhar}>
              <Share2 className="mr-2 h-4 w-4" /> Compartilhar
            </Button>
          </div>
          <Button asChild variant="outline" className="w-full">
            <a
              href={`https://wa.me/?text=${encodeURIComponent(mensagem)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <LogoMarca marca="whatsapp" className="mr-2" /> Enviar no WhatsApp
            </a>
          </Button>
          {/* com a loja no ar: sinal via Pix com 1 clique (opcional, muda depois) */}
          <SinalViaPix shopId={shopId} contexto="configurar" />
        </>
      )}
      <Button className="w-full" onClick={() => navigate({ to: "/admin" })}>
        Ir para o painel
      </Button>
    </section>
  );
}
