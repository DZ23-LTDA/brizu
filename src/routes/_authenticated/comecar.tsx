import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Scissors, Store } from "lucide-react";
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

/**
 * Criar a propria barbearia. Gravacao principal: create_shop_with_owner
 * (SECURITY DEFINER). CNPJ/CEP sao conveniencia: preencher qualquer um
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
    if (!slugTocado) setSlug(slugify(nome));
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
      toast.success("Endereco preenchido pelo CEP");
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
    if (n.length < 3) return setErro("O nome precisa ter ao menos 3 caracteres.");
    if (s.length < 3) return setErro("O endereco precisa ter ao menos 3 caracteres.");
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)) {
      return setErro("Use apenas letras minusculas, numeros e hifens no endereco.");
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
        setErro("Esse endereco ja esta em uso. Escolha outro.");
        return;
      }

      const { data, error } = await supabase.rpc("create_shop_with_owner", {
        _name: n,
        _slug: s,
        ...(onlyDigits(telefone) ? { _phone: onlyDigits(telefone) } : {}),
      });
      if (error) {
        setErro(error.message);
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
        toast.success("Barbearia criada e pronta para receber agendamentos.");
        window.location.href = "/admin";
        return;
      }
      toast.success("Barbearia criada. Falta configurar o que o cliente precisa.");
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
            <Scissors className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
            <h1 className="text-xl font-semibold">Barbearia criada</h1>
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
              Sua página: /barbearia/{pendencias.slug}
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
          <Scissors className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
          <h1 className="text-2xl font-bold">Crie sua barbearia</h1>
          <p className="text-sm text-muted-foreground">
            Leva menos de um minuto. Voce pode ajustar tudo depois nas configuracoes.
          </p>
        </div>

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
                : "Digite o CNPJ para preencher nome e endereco automaticamente."}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="comecar-nome">Nome da barbearia</Label>
          <Input
            id="comecar-nome"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            placeholder="Barbearia do Ze"
            data-testid="comecar-nome"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="comecar-slug">Endereco da sua pagina</Label>
          <div className="flex items-center gap-1">
            <span className="text-sm text-muted-foreground">/b/</span>
            <Input
              id="comecar-slug"
              value={slug}
              onChange={(e) => {
                setSlugTocado(true);
                setSlug(e.target.value.toLowerCase());
              }}
              placeholder="barbearia-do-ze"
              data-testid="comecar-slug"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            E por este endereco que seus clientes vao agendar.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="comecar-cep">CEP (opcional - preenche o endereco)</Label>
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
          <Label htmlFor="comecar-endereco">Endereco (opcional)</Label>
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
          Criar barbearia
        </Button>

        <button
          type="button"
          className="w-full text-sm text-muted-foreground hover:text-foreground inline-flex items-center justify-center gap-2"
          onClick={() => navigate({ to: "/app" })}
        >
          <Store className="h-4 w-4" aria-hidden="true" />
          Sou cliente, quero so agendar
        </button>
      </Card>
    </div>
  );
}
