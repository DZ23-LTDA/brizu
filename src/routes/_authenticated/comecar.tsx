import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Store } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";

import { supabase } from "@/integrations/supabase/client";
import { useUserContexts } from "@/hooks/use-contexts";
import { setActiveContextKey, buildContextKey } from "@/lib/active-context";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { slugify } from "@/lib/slug";
import { lookupCep, lookupCnpj } from "@/lib/lookup.functions";
import { getOnboardingState } from "@/lib/onboarding.functions";
import { GRUPOS_RAMO, RAMOS, type RamoId } from "@/lib/ramos";
import { slugReservado } from "@/lib/slugs-reservados";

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
  component: ComecarPage,
});

function onlyDigits(s: string) {
  return (s || "").replace(/\D+/g, "");
}

function ComecarPage() {
  const navigate = useNavigate();
  const estadoOnboarding = useServerFn(getOnboardingState);
  const { contexts, loading } = useUserContexts();
  const [nome, setNome] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTocado, setSlugTocado] = useState(false);
  const [telefone, setTelefone] = useState("");
  // ordem de marcação: o primeiro ramo marcado é o principal
  const [ramos, setRamos] = useState<RamoId[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [pendencias, setPendencias] = useState<{
    ready: boolean;
    missing: string[];
    slug: string | null;
  } | null>(null);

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
  const runCepLookup = useServerFn(lookupCep);
  const runCnpjLookup = useServerFn(lookupCnpj);

  const jaTemLoja = contexts.some((c) => c.kind === "admin");

  useEffect(() => {
    if (!loading && jaTemLoja) navigate({ to: "/admin", replace: true });
  }, [loading, jaTemLoja, navigate]);

  useEffect(() => {
    // Sem nome ainda, o campo fica vazio (nada de endereço genérico pré-preenchido).
    if (!slugTocado) setSlug(nome.trim() ? slugify(nome) : "");
  }, [nome, slugTocado]);

  async function handleCnpjBlur() {
    const digits = onlyDigits(cnpj);
    setCnpjError(null);
    if (!digits) return;
    if (digits.length !== 14) {
      setCnpjError("CNPJ deve ter 14 digitos (opcional).");
      return;
    }
    setCnpjLoading(true);
    try {
      const r = await runCnpjLookup({ data: { cnpj: digits } });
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
        (e as Error).message || "Nao foi possivel consultar o CNPJ. Preencha manualmente.",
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
      setCepError("CEP deve ter 8 digitos (opcional).");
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
        (e as Error).message || "Nao foi possivel consultar o CEP. Preencha manualmente.",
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
        .eq("business_type", "barbearia")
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
            : error.message,
        );
        return;
      }

      const shopId = typeof data === "string" ? data : null;
      if (shopId) {
        const extra: {
          cnpj?: string;
          legal_name?: string;
          address?: string;
          city?: string;
          state?: string;
          zip?: string;
        } = {};
        if (onlyDigits(cnpj)) extra.cnpj = onlyDigits(cnpj);
        if (legalName.trim()) extra.legal_name = legalName.trim();
        if (address.trim()) extra.address = address.trim();
        if (city.trim()) extra.city = city.trim();
        if (stateUf.trim()) extra.state = stateUf.trim();
        if (onlyDigits(zip)) extra.zip = onlyDigits(zip);
        if (Object.keys(extra).length > 0) {
          try {
            await supabase.from("shops").update(extra).eq("id", shopId);
          } catch {
            // silencioso: dados opcionais; a loja foi criada com sucesso.
          }
        }
        setActiveContextKey(buildContextKey({ kind: "admin", role: "owner", shopId }));
      }
      /*
       * Em vez de mandar direto para o painel, o servidor diz o que falta.
       *
       * `getOnboardingState` chama `shop_ready_for_bookings` com gate de
       * membresia e devolve `{ ready, missing[] }`. É a autoridade — o cliente
       * não decide prontidão.
       *
       * A loja nasce com os sete dias em `business_hours.closed = true` e sem
       * `professional_services`, então o normal é `missing` não vazio. Mostrar
       * isso é mais honesto do que dizer "bem-vindo" e deixar a página pública
       * responder "Agendamento indisponível".
       */
      let pendencias = {
        ready: false,
        missing: ["schedule"] as string[],
        slug: null as string | null,
      };
      try {
        const estado = shopId ? await estadoOnboarding({ data: { shopId } }) : null;
        pendencias = {
          ready: Boolean(estado?.ready),
          missing: Array.isArray(estado?.missing) ? estado.missing : [],
          slug: null,
        };
      } catch {
        // silencioso: a loja foi criada; a checagem de prontidão é informativa.
      }
      setPendencias(pendencias);
      if (pendencias.ready) {
        toast.success("Empresa criada e pronta para receber agendamentos.");
        window.location.href = "/admin";
        return;
      }
      toast.success("Empresa criada. Falta configurar o que o cliente precisa.");
      return;
    } finally {
      setSalvando(false);
    }
  }

  if (pendencias) {
    /*
     * Cada item que falta leva ao lugar onde se resolve.
     *
     * O código vem de `shop_ready_for_bookings`; a rota é a tela que muda o
     * estado que a view consulta. Sem isto, a lista é um diagnóstico — com
     * isto, é um caminho.
     */
    const acoes: Record<string, { rotulo: string; to: string }> = {
      no_valid_schedule: { rotulo: "Horário de funcionamento aberto", to: "/admin/funcionamento" },
      no_public_active_service: {
        rotulo: "Ao menos um serviço ativo e público",
        to: "/admin/servicos",
      },
      no_active_professional: {
        rotulo: "Ao menos um profissional ativo",
        to: "/admin/profissionais",
      },
      no_bookable_service_professional: {
        rotulo: "Serviço vinculado ao profissional",
        to: "/admin/profissionais",
      },
      no_location: { rotulo: "Endereço de atendimento", to: "/admin/configuracoes" },
      invalid_slug: { rotulo: "Link público válido", to: "/admin/configuracoes" },
      bookings_disabled: { rotulo: "Agendamento online ligado", to: "/admin/funcionamento" },
      plan_not_active: { rotulo: "Plano ativo", to: "/admin/assinaturas" },
    };
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-background">
        <Card className="w-full max-w-md p-6 space-y-4">
          <div className="space-y-2 text-center">
            <Store className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
            <h1 className="text-xl font-semibold">Empresa criada</h1>
            <p className="text-sm text-muted-foreground">
              {pendencias.ready
                ? "Está pronta para receber agendamentos."
                : "Falta configurar o que o cliente precisa para agendar."}
            </p>
          </div>

          {!pendencias.ready && pendencias.missing.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm space-y-2">
              <p className="font-medium">O que ainda falta</p>
              <ul className="space-y-2">
                {pendencias.missing.map((m) => {
                  const acao = acoes[m];
                  return (
                    <li key={m} className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">{acao?.rotulo ?? m}</span>
                      {acao && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => navigate({ to: acao.to as never })}
                        >
                          Resolver
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-muted-foreground pt-1">
                Enquanto algum item faltar, a sua página pública responde “Agendamento
                indisponível”.
              </p>
            </div>
          )}

          {pendencias.slug && (
            <p className="text-xs text-muted-foreground text-center break-all">
              Sua página: brizu.com.br/{pendencias.slug}
            </p>
          )}

          <Button className="w-full" onClick={() => navigate({ to: "/admin/funcionamento" })}>
            Configurar horários
          </Button>
          <button
            type="button"
            className="w-full text-sm text-muted-foreground hover:text-foreground"
            onClick={() => navigate({ to: "/admin" })}
          >
            Ir para o painel
          </button>
        </Card>
      </div>
    );
  }
  if (loading || jaTemLoja) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="w-full max-w-md p-6 space-y-5">
        <div className="space-y-2 text-center">
          <Store className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
          <h1 className="text-2xl font-bold">Crie sua empresa</h1>
          <p className="text-sm text-muted-foreground">
            Leva menos de um minuto. Você pode ajustar tudo depois nas configurações.
          </p>
        </div>

        <fieldset className="space-y-3" data-testid="comecar-ramos">
          <legend className="text-sm font-medium">Qual é o seu ramo?</legend>
          <p className="text-xs text-muted-foreground">
            Pode marcar mais de um. O primeiro que você marcar vira o principal.
          </p>
          {GRUPOS_RAMO.map((grupo) => (
            <div key={grupo.id} className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {grupo.nome}
              </p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {RAMOS.filter((r) => r.grupo === grupo.id).map((r) => {
                  const marcado = ramos.includes(r.id);
                  const principal = ramos[0] === r.id;
                  return (
                    <label
                      key={r.id}
                      className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                    >
                      <input
                        type="checkbox"
                        name="ramo"
                        value={r.id}
                        checked={marcado}
                        onChange={(e) =>
                          setRamos((atual) =>
                            e.target.checked ? [...atual, r.id] : atual.filter((id) => id !== r.id),
                          )
                        }
                        className="h-4 w-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 flex-1">{r.descricao}</span>
                      {principal && (
                        <span className="shrink-0 rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">
                          principal
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </fieldset>

        <div className="space-y-2">
          <Label htmlFor="comecar-cnpj">CNPJ (opcional - preenche tudo)</Label>
          <Input
            id="comecar-cnpj"
            value={cnpj}
            onChange={(e) => setCnpj(e.target.value)}
            onBlur={handleCnpjBlur}
            placeholder="00.000.000/0000-00"
            inputMode="numeric"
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

        {erro && (
          <p className="text-sm text-destructive" data-testid="comecar-erro">
            {erro}
          </p>
        )}

        <Button className="w-full" onClick={criar} disabled={salvando} data-testid="comecar-criar">
          {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Criar empresa
        </Button>

        <button
          type="button"
          className="w-full text-sm text-muted-foreground hover:text-foreground inline-flex items-center justify-center gap-2"
          onClick={() => navigate({ to: "/app" })}
        >
          <Store className="h-4 w-4" aria-hidden="true" />
          Sou cliente, quero só agendar
        </button>
      </Card>
    </div>
  );
}
