import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, Loader2, Store } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";

import { supabase } from "@/integrations/supabase/client";
import { ConviteChaveDeAcesso } from "@/components/conta/convite-chave-de-acesso";
import { useUserContexts } from "@/hooks/use-contexts";
import { setActiveContextKey, buildContextKey } from "@/lib/loja/active-context";
import { CampoDeIndicacao } from "@/components/shop/campo-de-indicacao";
import { EscolhaDeRamos } from "@/components/shop/escolha-de-ramos";
import { PerguntasDoComeco } from "@/components/shop/perguntas-do-comeco";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WhatsappHumano } from "@/components/public/whatsapp-humano";
import { FALHA_AO_INFORMAR, textoDaResposta } from "@/lib/loja/indicacao-entre-estabelecimentos";
import { slugify } from "@/lib/loja/slug";
import { lookupCep, lookupCnpj } from "@/lib/clientes/lookup.functions";
import { CNPJ_INVALIDO, cnpjValido, normalizarCnpj } from "@/lib/comum/cnpj";
import type { RamoId } from "@/lib/loja/ramos";
import { slugReservado } from "@/lib/loja/slugs-reservados";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { logger } from "@/lib/infra/logger";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { AVISO_CONTA_SEM_EMAIL, temEmailVerdadeiro } from "@/lib/conta/email-verdadeiro";
import { telaDoPlano } from "@/lib/infra/app-nativo";

/**
 * Criar a propria empresa (qualquer ramo do Brizu). Gravacao principal:
 * brizu_criar_empresa (SECURITY DEFINER), que cria a empresa e grava os ramos
 * escolhidos na mesma transacao. CNPJ/CEP sao conveniencia: preencher qualquer um
 * autocompleta nome e endereco via BrasilAPI/ViaCEP (mesma engine de
 * lookup.functions.ts ja usada em /admin/configuracoes). Dados extras gravados
 * num update owner-scoped apos a criacao (best-effort, nunca bloqueia).
 */

export const Route = createFileRoute("/_authenticated/comecar")({
  ssr: false,
  // `nova=1`: quem já tem estabelecimento cadastra outra unidade (1.231); `indicacao`: o código do link (1.234)
  validateSearch: (busca: Record<string, unknown>): { nova?: 1; indicacao?: string } => ({
    ...(String(busca.nova) === "1" ? { nova: 1 as const } : {}),
    ...(typeof busca.indicacao === "string" ? { indicacao: busca.indicacao } : {}),
  }),
  component: ComecarPage,
});

function onlyDigits(s: string) {
  return (s || "").replace(/\D+/g, "");
}

/** Nulo quando registrou; senão, a frase para a dona nova. A empresa já existe: falha aqui não desfaz a criação. */
async function informarQuemIndicou(shopId: string, codigo: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("brizu_informar_indicacao", {
      _shop_id: shopId,
      _codigo: codigo,
    });
    if (error) {
      logger.warn("comecar_indicacao_nao_registrada", { codigo: error.code });
      return FALHA_AO_INFORMAR;
    }
    return data === "registrada" ? null : textoDaResposta(data);
  } catch {
    return FALHA_AO_INFORMAR;
  }
}

/** Recarga completa para os contextos do usuário já trazerem o estabelecimento novo. */
function seguirParaOAssistente() {
  toast.success("Empresa criada! Agora vamos deixar tudo pronto em poucos passos.");
  window.location.href = "/configurar";
}

function ComecarPage() {
  const navigate = useNavigate();
  const { contexts, loading } = useUserContexts();
  const busca = Route.useSearch();
  const pediuOutra = busca.nova === 1;
  // outra unidade é só de quem já é dona: gerência e recepção continuam indo para o painel
  const outraUnidade = pediuOutra && contexts.some((c) => c.kind === "admin" && c.role === "owner");
  const [nome, setNome] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTocado, setSlugTocado] = useState(false);
  const [telefone, setTelefone] = useState("");
  // ordem de marcação: o primeiro ramo marcado é o principal
  const [ramos, setRamos] = useState<RamoId[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const [cnpj, setCnpj] = useState("");
  const [zip, setZip] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [stateUf, setStateUf] = useState("");
  const [legalName, setLegalName] = useState("");
  const [cepLoading, setCepLoading] = useState(false);
  const [cepError, setCepError] = useState<string | null>(null);
  const [cnpjLoading, setCnpjLoading] = useState(false);
  const [cnpjError, setCnpjError] = useState<string | null>(null);
  // bloco "Mais dados (opcional)": abre sozinho quando um campo dele tem erro,
  // para a mensagem nunca apontar para um campo escondido
  const [maisDados, setMaisDados] = useState(false);
  // o que não ficou gravado depois de a empresa nascer: a tela troca para a confirmação com os avisos
  const [pendencias, setPendencias] = useState<{ dados: boolean; indicacao: string | null } | null>(
    null,
  );
  const [indicacaoDoLink] = useState(busca.indicacao ?? "");
  const [indicacao, setIndicacao] = useState(indicacaoDoLink);
  // criado o estabelecimento, as três perguntas aparecem antes de seguir para o assistente
  const [perguntasDe, setPerguntasDe] = useState<string | null>(null);
  useEffect(() => {
    if (cnpjError || cepError) setMaisDados(true);
  }, [cnpjError, cepError]);
  const runCepLookup = useServerFn(lookupCep);
  const runCnpjLookup = useServerFn(lookupCnpj);

  // só o aviso: quem decide se há teste é o banco, na criação
  const [semTeste, setSemTeste] = useState(false);
  useEffect(() => {
    let saiu = false;
    void supabase.rpc("brizu_ja_usei_o_teste_gratis").then(({ data, error }) => {
      if (error) logger.warn("comecar_teste_gratis_nao_consultado", { codigo: error.code });
      else if (!saiu) setSemTeste(data === true);
    });
    return () => {
      saiu = true;
    };
  }, []);

  // conta só de telefone: o banco recusaria no fim do formulário, então o caminho aparece antes dele. Sem conseguir ler
  // a sessão, o formulário abre e quem decide é o banco
  const [semEmail, setSemEmail] = useState(false);
  const [saindo, setSaindo] = useState(false);
  useEffect(() => {
    let cancelado = false;
    supabase.auth.getSession().then(
      ({ data }) => {
        if (!cancelado && data.session) setSemEmail(!temEmailVerdadeiro(data.session.user));
      },
      () => undefined,
    );
    return () => {
      cancelado = true;
    };
  }, []);

  async function cadastrarComEmail() {
    setSaindo(true);
    // a volta leva o que o link trouxe: sem isso a indicação se perdia na troca de conta
    const volta = new URLSearchParams();
    if (pediuOutra) volta.set("nova", "1");
    if (indicacao.trim()) volta.set("indicacao", indicacao.trim());
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
      await navigate({
        to: "/login",
        search: { cadastro: true, redirect: volta.size > 0 ? `/comecar?${volta}` : "/comecar" },
      });
    } catch {
      toast.error("Não foi possível sair desta conta. Tente de novo.");
      setSaindo(false);
    }
  }

  const jaTemLoja = contexts.some((c) => c.kind === "admin");

  useEffect(() => {
    // com as perguntas na tela, o estabelecimento recém-criado não manda a pessoa embora
    if (!loading && jaTemLoja && !outraUnidade && !perguntasDe) {
      navigate({ to: "/admin", replace: true });
    }
  }, [loading, jaTemLoja, outraUnidade, perguntasDe, navigate]);

  useEffect(() => {
    // Sem nome ainda, o campo fica vazio (nada de endereço genérico pré-preenchido).
    if (!slugTocado) setSlug(nome.trim() ? slugify(nome) : "");
  }, [nome, slugTocado]);

  async function handleCnpjBlur() {
    // texto, não só dígitos: o CNPJ alfanumérico tem letras (TEC-09)
    setCnpjError(null);
    if (!cnpj.trim()) return;
    // valida o texto digitado antes de normalizar: lixo não é "consertado"
    if (!cnpjValido(cnpj)) {
      setCnpjError(CNPJ_INVALIDO);
      return;
    }
    setCnpjLoading(true);
    try {
      const r = await runCnpjLookup({ data: { cnpj: normalizarCnpj(cnpj) } });
      if (r.razao_social && !legalName) setLegalName(r.razao_social);
      if (!nome && (r.nome_fantasia || r.razao_social)) {
        setNome(r.nome_fantasia || r.razao_social);
      }
      if (!telefone && r.telefone) setTelefone(r.telefone);
      if (!zip && r.cep) setZip(r.cep);
      if (!address && r.logradouro) {
        setAddress([r.logradouro, r.numero, r.bairro].filter(Boolean).join(", "));
      }
      if (!city && r.municipio) setCity(r.municipio);
      if (!stateUf && r.uf) setStateUf(r.uf);
      toast.success("Dados da empresa preenchidos pelo CNPJ");
    } catch (e) {
      setCnpjError(
        mensagemDeErroParaTela(e, "Não foi possível consultar o CNPJ. Preencha manualmente."),
      );
    } finally {
      setCnpjLoading(false);
    }
  }

  async function handleCepBlur() {
    const digits = onlyDigits(zip);
    setCepError(null);
    if (!digits) return;
    if (digits.length !== 8) {
      setCepError("CEP deve ter 8 dígitos (opcional).");
      return;
    }
    setCepLoading(true);
    try {
      const r = await runCepLookup({ data: { cep: digits } });
      if (r.street && !address) setAddress(r.street);
      if (r.city && !city) setCity(r.city);
      if (r.state && !stateUf) setStateUf(r.state);
      toast.success("Endereço preenchido pelo CEP");
    } catch (e) {
      setCepError(
        mensagemDeErroParaTela(e, "Não foi possível consultar o CEP. Preencha manualmente."),
      );
    } finally {
      setCepLoading(false);
    }
  }

  async function criar() {
    setErro(null);
    const n = nome.trim();
    const s = slug.trim();
    if (ramos.length === 0) return setErro("Marque ao menos um ramo de atividade.");
    if (n.length < 3) return setErro("O nome precisa ter ao menos 3 caracteres.");
    if (s.length < 3) return setErro("O endereço precisa ter ao menos 3 caracteres.");
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)) {
      return setErro("Use apenas letras minúsculas, números e hifens no endereço.");
    }
    // CNPJ é opcional, mas se vier tem de ser válido: nada de criar a loja e
    // descartar o CNPJ em silêncio (revisão DeepSeek, TEC-09)
    if (cnpj.trim() && !cnpjValido(cnpj)) {
      setMaisDados(true);
      return setErro(CNPJ_INVALIDO);
    }
    if (slugReservado(s)) {
      return setErro("Esse endereço é reservado do site. Escolha outro (ex.: o nome da empresa).");
    }

    setSalvando(true);
    try {
      // Slug e unico POR VERTICAL (a constraint global shops_slug_key foi
      // removida pela migration 20260827001000). Sem filtrar business_type esta
      // checagem recusaria um endereco livre so porque um SALAO ja o usa, e
      // quebraria com "multiple rows returned" numa colisao.
      const { data: existente } = await supabase
        .from("shops")
        .select("id")
        .eq("slug", s)
        .in("business_type", [...CURRENT_VERTICAL.businessTypes])
        .limit(1)
        .maybeSingle();
      if (existente) {
        setErro("Esse endereço já está em uso. Escolha outro.");
        return;
      }

      const { data, error } = await supabase.rpc("brizu_criar_empresa", {
        _name: n,
        _slug: s,
        _ramos: ramos,
        ...(onlyDigits(telefone) ? { _phone: onlyDigits(telefone) } : {}),
      });
      if (error) {
        setErro(
          error.message.includes("shops_slug_nao_reservado")
            ? "Esse endereço é reservado do site. Escolha outro (ex.: o nome da empresa)."
            : mensagemDeErroParaTela(
                error,
                "Não foi possível criar o estabelecimento. Tente de novo.",
              ),
        );
        return;
      }

      const shopId = typeof data === "string" ? data : null;
      let comecouSemTeste = semTeste;
      if (shopId) {
        // o aviso da abertura pode ter envelhecido: vale o que o banco decidiu ao criar
        const situacao = await supabase.rpc("brizu_situacao_do_teste_gratis", { _shop_id: shopId });
        if (situacao.error) {
          logger.warn("comecar_situacao_do_teste_nao_consultada", { codigo: situacao.error.code });
        } else {
          comecouSemTeste = situacao.data === "sem_teste";
          setSemTeste(comecouSemTeste);
        }
        const indicacaoRecusada = indicacao.trim()
          ? await informarQuemIndicou(shopId, indicacao)
          : null;
        let salvou = true;
        const extra: {
          cnpj?: string;
          legal_name?: string;
          address?: string;
          city?: string;
          state?: string;
          zip?: string;
        } = {};
        if (normalizarCnpj(cnpj)) extra.cnpj = normalizarCnpj(cnpj);
        if (legalName.trim()) extra.legal_name = legalName.trim();
        if (address.trim()) extra.address = address.trim();
        if (city.trim()) extra.city = city.trim();
        if (stateUf.trim()) extra.state = stateUf.trim();
        if (onlyDigits(zip)) extra.zip = onlyDigits(zip);
        if (Object.keys(extra).length > 0) {
          // a loja já existe: falha aqui não desfaz a criação, mas o dono fica
          // sabendo que CNPJ e endereço não foram salvos e onde preencher
          // salvo = o banco devolveu a linha (um UPDATE barrado pela RLS volta
          // sem erro e com zero linhas)
          salvou = false;
          let motivo = "excecao";
          try {
            const { data: gravada, error: erroExtra } = await supabase
              .from("shops")
              .update(extra)
              .eq("id", shopId)
              .select("id");
            salvou = !erroExtra && (gravada ?? []).length === 1;
            motivo = erroExtra ? `erro:${erroExtra.code ?? "sem_codigo"}` : "zero_linhas";
          } catch {
            salvou = false;
          }
          if (!salvou) {
            // sinal para a operação (sem CNPJ, endereço nem texto do erro): uma
            // quebra de permissão aqui afetaria toda loja nova
            logger.warn("comecar_dados_opcionais_nao_salvos", { shopId, motivo });
          }
        }
        setActiveContextKey(buildContextKey({ kind: "admin", role: "owner", shopId }));
        if (!salvou || indicacaoRecusada) {
          // não redireciona: o aviso ficaria para trás na troca de página. A tela
          // troca para a confirmação com o aviso e o botão de seguir.
          setPendencias({ dados: !salvou, indicacao: indicacaoRecusada });
          return;
        }
      }
      /*
       * Criada a empresa, o dono segue para o assistente (/configurar): horário,
       * serviços, quem atende, endereço/fotos, WhatsApp e o link no ar. Recarga
       * completa para os contextos do usuário já trazerem a loja nova.
       * Sem período de teste o assistente não grava: primeiro vem o plano.
       */
      if (comecouSemTeste) {
        window.location.href = telaDoPlano();
        return;
      }
      if (shopId) {
        setPerguntasDe(shopId);
        return;
      }
      seguirParaOAssistente();
      return;
    } finally {
      setSalvando(false);
    }
  }

  if (perguntasDe) {
    return <PerguntasDoComeco shopId={perguntasDe} aoSeguir={seguirParaOAssistente} />;
  }

  if (pendencias) {
    // a empresa existe; só o que está no aviso não foi gravado. Sem formulário
    // aqui, para ninguém criar a empresa de novo.
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-background">
        <Card
          className="w-full max-w-md p-6 space-y-4 text-center"
          role="status"
          data-testid="comecar-pendencias"
        >
          <CheckCircle2 className="mx-auto h-8 w-8 text-status-sucesso-fg" aria-hidden="true" />
          <h1 className="text-2xl font-bold">Empresa criada</h1>
          {pendencias.dados && (
            <p className="text-sm text-muted-foreground">
              Só não conseguimos salvar o CNPJ e o endereço. Você preenche de novo em Configurações,
              na aba &quot;Contato &amp; Endereço&quot;.
            </p>
          )}
          {pendencias.indicacao && (
            <p className="text-sm text-muted-foreground" data-testid="comecar-indicacao-recusada">
              A indicação não foi registrada. {pendencias.indicacao} Dá para informar em até 7 dias,
              em Configurações.
            </p>
          )}
          <Button
            className="w-full"
            onClick={() => (window.location.href = semTeste ? telaDoPlano() : "/configurar")}
          >
            {semTeste ? "Escolher um plano" : "Continuar a configuração"}
          </Button>
          {pendencias.dados && (
            <Button
              variant="outline"
              className="w-full"
              onClick={() => (window.location.href = "/admin/configuracoes?aba=contato")}
            >
              Preencher CNPJ e endereço agora
            </Button>
          )}
        </Card>
      </div>
    );
  }

  if (loading || (jaTemLoja && !outraUnidade)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (semEmail) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-background">
        <Card className="w-full max-w-md p-6 space-y-4 text-center" data-testid="comecar-sem-email">
          <Store className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
          <h1 className="text-2xl font-bold">Falta o seu e-mail</h1>
          <p className="text-sm">{AVISO_CONTA_SEM_EMAIL}</p>
          <p className="text-sm text-muted-foreground">
            Assim o estabelecimento continua seu, mesmo que você troque de número. Você pode colocar
            e-mail e senha nesta conta, que guarda os seus agendamentos, ou usar outra só para o
            estabelecimento.
          </p>
          <Button
            className="w-full"
            onClick={() => void navigate({ to: "/app/perfil", hash: "email-da-conta" })}
          >
            Colocar e-mail nesta conta
          </Button>
          <Button
            variant="outline"
            className="w-full"
            disabled={saindo}
            onClick={() => void cadastrarComEmail()}
          >
            {saindo && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Usar outra conta
          </Button>
          <Button
            variant="outline"
            className="w-full"
            onClick={() => void navigate({ to: "/app" })}
          >
            Voltar aos meus agendamentos
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-4 bg-background">
      <div className="w-full max-w-md empty:hidden">
        <ConviteChaveDeAcesso />
      </div>
      <Card className="w-full max-w-md p-6 space-y-5">
        <div className="space-y-2 text-center">
          <Store className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
          <h1 className="text-2xl font-bold">
            {outraUnidade ? "Cadastrar outra unidade" : "Crie sua empresa"}
          </h1>
          <p className="text-sm text-muted-foreground">
            Leva menos de um minuto. Você pode ajustar tudo depois nas configurações.
          </p>
        </div>

        {outraUnidade && (
          <p
            role="note"
            className="rounded-lg border border-status-aviso/50 bg-status-aviso/10 p-3 text-sm"
          >
            Cada unidade paga o próprio plano.
            {semTeste && " Como você já usou o seu, esta unidade começa sem teste grátis."}{" "}
            <a href="/admin" className="underline">
              Voltar ao painel
            </a>
          </p>
        )}

        <EscolhaDeRamos
          legenda="Qual é o seu ramo?"
          ramos={ramos}
          aoMudar={setRamos}
          data-testid="comecar-ramos"
        />

        <div className="space-y-2">
          <Label htmlFor="comecar-nome">Nome da empresa</Label>
          <Input
            id="comecar-nome"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            placeholder="Studio da Ana"
            data-testid="comecar-nome"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="comecar-slug">Endereço da sua página</Label>
          <div className="flex items-center gap-1">
            <span className="shrink-0 text-sm text-muted-foreground">brizu.com.br/</span>
            <Input
              id="comecar-slug"
              value={slug}
              onChange={(e) => {
                setSlugTocado(true);
                setSlug(e.target.value.toLowerCase());
              }}
              placeholder="studio-da-ana"
              data-testid="comecar-slug"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            É por este endereço que seus clientes vão agendar.
          </p>
        </div>

        {indicacaoDoLink && <CampoDeIndicacao codigo={indicacao} aoMudar={setIndicacao} />}

        {/* G6, item 3: o mínimo para criar é ramo e nome (o endereço da página
            sai do nome). Endereço e WhatsApp são pedidos de novo no assistente
            (/configurar, passo "Contato e fotos"); o CNPJ se edita em /admin/configuracoes,
            aba "Contato & Endereço". Por isso ficam recolhidos aqui. */}
        <details
          className="group rounded-lg border px-3 py-2 [&_summary::-webkit-details-marker]:hidden"
          data-testid="comecar-mais-dados"
          open={maisDados}
          onToggle={(e) => setMaisDados(e.currentTarget.open)}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 text-sm font-medium any-pointer-coarse:min-h-11">
            <span>
              Mais dados (opcional)
              <span className="block text-xs font-normal text-muted-foreground">
                CNPJ preenche nome e endereço sozinho. Dá para fazer depois.
              </span>
            </span>
            <ChevronDown
              className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <div className="space-y-5 pt-3">
            <div className="space-y-2">
              <Label htmlFor="comecar-cnpj">CNPJ (opcional - preenche tudo)</Label>
              <Input
                id="comecar-cnpj"
                value={cnpj}
                onChange={(e) => setCnpj(e.target.value)}
                onBlur={handleCnpjBlur}
                placeholder="00.000.000/0000-00"
                // texto: o CNPJ novo tem letras (TEC-09)
                autoCapitalize="characters"
                autoComplete="off"
                data-testid="comecar-cnpj"
              />
              <p className="text-xs text-muted-foreground">
                {cnpjLoading
                  ? "Consultando CNPJ..."
                  : cnpjError
                    ? cnpjError
                    : "Digite o CNPJ para preencher nome e endereço automaticamente."}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="comecar-cep">CEP (opcional, preenche o endereço)</Label>
              <Input
                id="comecar-cep"
                value={zip}
                onChange={(e) => setZip(e.target.value)}
                onBlur={handleCepBlur}
                placeholder="00000-000"
                inputMode="numeric"
                data-testid="comecar-cep"
              />
              <p className="text-xs text-muted-foreground">
                {cepLoading
                  ? "Consultando CEP..."
                  : cepError
                    ? cepError
                    : "Digite o CEP para preencher rua, cidade e UF."}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="comecar-endereco">Endereço (opcional)</Label>
              <Input
                id="comecar-endereco"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Rua, numero, bairro"
                data-testid="comecar-endereco"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 space-y-2">
                <Label htmlFor="comecar-cidade">Cidade</Label>
                <Input
                  id="comecar-cidade"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Cidade"
                  data-testid="comecar-cidade"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="comecar-uf">UF</Label>
                <Input
                  id="comecar-uf"
                  value={stateUf}
                  onChange={(e) => setStateUf(e.target.value.toUpperCase().slice(0, 2))}
                  placeholder="UF"
                  maxLength={2}
                  data-testid="comecar-uf"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="comecar-telefone">WhatsApp (opcional)</Label>
              <Input
                id="comecar-telefone"
                value={telefone}
                onChange={(e) => setTelefone(e.target.value)}
                placeholder="(11) 99999-0000"
                data-testid="comecar-telefone"
              />
            </div>

            {!indicacaoDoLink && <CampoDeIndicacao codigo={indicacao} aoMudar={setIndicacao} />}
          </div>
        </details>

        {semTeste && (
          <div
            role="note"
            className="rounded-lg border border-status-aviso/50 bg-status-aviso/10 p-3 text-sm"
            data-testid="comecar-sem-teste"
          >
            <p className="font-semibold">Este estabelecimento começa sem período de teste</p>
            <p className="text-muted-foreground">
              O teste grátis vale uma vez por responsável, e você já usou o seu. Depois de criar,
              escolha um plano para começar a usar.
            </p>
          </div>
        )}

        {erro && (
          <p className="text-sm text-destructive" data-testid="comecar-erro">
            {erro}
          </p>
        )}

        <Button className="w-full" onClick={criar} disabled={salvando} data-testid="comecar-criar">
          {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Criar empresa
        </Button>

        {/* G6, item 5: travou no cadastro, fala com uma pessoa */}
        <WhatsappHumano pagina="cadastro da empresa" className="w-full" />

        <button
          type="button"
          className="w-full text-sm text-muted-foreground hover:text-foreground inline-flex items-center justify-center gap-2 any-pointer-coarse:min-h-11"
          onClick={() => navigate({ to: "/app" })}
        >
          <Store className="h-4 w-4" aria-hidden="true" />
          Sou cliente, quero só agendar
        </button>
      </Card>
    </div>
  );
}
