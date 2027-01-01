import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  fotoDaGestao,
  getBarberAvatar,
  handleBarberAvatarError,
} from "@/lib/conteudo/default-images";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { useCallback, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { DescricaoDeDesativar } from "@/components/admin/descricao-de-desativar";
import { relogioDaLoja } from "@/lib/shop-clock";
import { SaidasPedidas } from "@/components/admin/saidas-pedidas";
import { GoogleDeQuemSaiu } from "@/components/admin/google-de-quem-saiu";
import { CampoDeFoto, type FotoEscolhida } from "@/components/admin/campo-de-foto";
import { prepararFotoDePerfil } from "@/lib/conta/preparar-foto-de-perfil";
import { salvarFotoDoProfissional } from "@/lib/loja/foto-do-profissional.functions";
import { AcessoDoProfissional } from "@/components/admin/acesso-do-profissional";
import { ProfessionalGoogleCalendar } from "@/components/admin/professional-google-calendar";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { professionalSchema, type ProfessionalInput } from "@/lib/comum/validation";
import type { Professional } from "@/integrations/supabase/types-helpers";
import { chaveDoExcesso } from "@/hooks/use-excesso-de-profissionais";
import { chaveDeVinculos } from "@/hooks/use-servicos-sem-profissional";
import {
  salvarValoresProprios,
  syncProfessionalServices,
} from "@/lib/loja/professionals-core.functions";
import { ValoresProprios } from "@/components/profissionais/valores-proprios";
import {
  SEM_VALOR_PROPRIO,
  lerDigitados,
  paraDigitar,
  type ValoresDigitados,
} from "@/lib/loja/valores-proprios";
import { textoAlternativoDaFoto } from "@/lib/conta/foto-de-perfil";
import { urlDaFotoPropria } from "@/lib/conta/foto-de-perfil-url";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import {
  AVISO_LIMITE_DE_PROFISSIONAIS,
  mensagemDeErroParaTela,
} from "@/lib/comum/mensagem-de-erro";
import { lerSituacaoDeVinculos } from "@/lib/loja/ler-vinculos-de-servicos";
import {
  AVISO_DE_CONFERENCIA_FALHOU,
  avisoDeServicosQueSomem,
  servicosQueFicariamSoltos,
} from "@/lib/loja/servicos-sem-profissional";
import { exemploDeServicos } from "@/lib/loja/servicos-sugeridos";

/**
 * O texto a juntar à confirmação quando salvar ou desativar deixaria serviço ativo e visível sem ninguém
 * para atender (ele some do agendamento online e da Sofia). Vazio: nada a avisar. Leitura que falha não
 * vira "tudo certo": o texto diz que não deu para conferir.
 */
async function confirmacaoDeServicosQueSomem(
  shopId: string,
  professionalId: string,
  novoAtivo: boolean,
  novosServicos: (situacao: {
    vinculos: readonly { service_id: string; professional_id: string }[];
  }) => string[],
): Promise<string> {
  try {
    const situacao = await lerSituacaoDeVinculos(shopId);
    const soltos = servicosQueFicariamSoltos(
      situacao,
      professionalId,
      novoAtivo,
      novosServicos(situacao),
    );
    return soltos.length === 0 ? "" : avisoDeServicosQueSomem(soltos);
  } catch {
    return AVISO_DE_CONFERENCIA_FALHOU;
  }
}

type ServiceOption = {
  price: number;
  duration_minutes: number;
  preco_tipo: string;
  id: string;
  name: string;
  active: boolean;
  public_visible: boolean;
};

export const Route = createFileRoute("/_authenticated/admin/profissionais")({
  component: ProfessionalsPage,
});

const SEM_PROFISSIONAIS: Professional[] = [];

function ProfessionalsPage() {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  const { contexts, loading: carregandoPapel, erro: erroDoPapel } = useUserContexts();
  // o papel é o da pessoa NA LOJA resolvida. Conectar o Google Agenda de um
  // profissional é só da dona ou do admin (is_shop_owner no servidor): leva
  // nome e telefone dos clientes para a conta Google de quem conecta.
  const papel = contexts.find((c) => c.kind === "admin" && c.shopId === shop?.id)?.role;
  // null = ainda não dá para saber (papel ou loja carregando, ou a leitura do
  // papel falhou): não mostra o bloco nem diz "só a dona" à dona. O servidor
  // segue sendo quem decide (403 para quem não pode).
  const papelIndefinido = carregandoPapel || lendoLoja || !shop || Boolean(erroDoPapel);
  const donaOuSocia = papel === "owner" || papel === "admin";
  const podeConectarGoogle = papelIndefinido ? null : donaOuSocia;
  // cadastrar e editar (nome, comissão, serviços) é da dona e da sócia, como no banco; a gerente só
  // desativa e reativa. Sem o papel lido, mostra os botões: o banco recusa e a tela diz o motivo.
  const podeEditar = papelIndefinido || donaOuSocia;
  // profissionais presos à loja que os carregou (troca de loja não mostra os da anterior)
  const {
    dados: rows,
    iniciar,
    emVigor,
  } = useDadosDaLoja<Professional[]>(shop?.id ?? null, SEM_PROFISSIONAIS);
  // quem está com a desativação perguntando (ConfirmarAcao, no lugar do confirm() do navegador)
  const [aDesativar, setADesativar] = useState<{
    profissional: Professional;
    aviso: string;
  } | null>(null);
  // id de quem está sendo reativado (trava o botão até a resposta)
  const [reativando, setReativando] = useState<string | null>(null);
  const cliente = useQueryClient();
  // gravou profissional ou vínculo: o aviso de "serviço sem ninguém" do painel e do Início se refaz
  const refazerAvisos = useCallback(() => {
    void cliente.invalidateQueries({ queryKey: chaveDeVinculos(shop?.id) });
    void cliente.invalidateQueries({ queryKey: ["shop-readiness", shop?.id] });
    void cliente.invalidateQueries({ queryKey: chaveDoExcesso(shop?.id) });
  }, [cliente, shop?.id]);
  const [loading, setLoading] = useState(true);
  // loja cuja lista não carregou (vale só para a loja em vigor)
  const [erroLista, setErroLista] = useState<string | null>(null);
  const listaFalhou = erroLista !== null && erroLista === (shop?.id ?? null);
  const [editing, setEditing] = useState<Professional | null>(null);
  const [open, setOpen] = useState(false);
  // id do profissional -> URL da foto que ele mesmo pôs (vale antes da photo_url)
  const [fotosProprias, setFotosProprias] = useState<Record<string, string>>({});

  // trocou de loja: fecha a edição aberta, que aponta para a anterior
  const [lojaDoDialogo, setLojaDoDialogo] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDoDialogo) {
    setLojaDoDialogo(shop?.id ?? null);
    setOpen(false);
    setEditing(null);
  }

  const load = useCallback(async () => {
    if (!shop) {
      setLoading(false);
      return;
    }
    // um load() antigo (de antes da troca) não toca em nada
    if (!emVigor(shop.id)) return;
    const carga = iniciar(shop.id);
    setLoading(true);
    // cada leitura vale por si e falha de rede vira erro (nunca spinner eterno):
    // a das fotos, que é auxiliar, não segura a lista (PLANO-BRIZU 2.3b)
    const comoResposta = <T,>(p: PromiseLike<T>) =>
      Promise.resolve(p).catch((e: unknown) => ({
        data: null,
        error: { message: e instanceof Error ? e.message : "falha de rede" },
      }));
    const [{ data, error }, fotos] = await Promise.all([
      comoResposta(supabase.rpc("list_professionals_admin", { _shop_id: shop.id })),
      // foto que o próprio profissional pôs (migração 20261124002010); a
      // função ainda não está nos tipos gerados
      comoResposta(
        (
          supabase.rpc as unknown as (
            fn: string,
            args: Record<string, unknown>,
          ) => Promise<{
            data: { professional_id: string; foto_propria: string }[] | null;
            error: { message: string } | null;
          }>
        )("fotos_proprias_dos_profissionais", { _shop_id: shop.id }),
      ),
    ]);
    if (!carga.vale()) return;
    // lista que não carregou não é "nenhum profissional": aviso com Tentar de
    // novo no lugar da lista (PLANO-BRIZU 2.3b)
    setErroLista(error ? shop.id : null);
    // sem saber quem tem foto própria, a gerência podia editar a URL achando
    // que muda a vitrine (a foto própria vale antes): avisa
    if (fotos.error)
      toast.error("Não conseguimos conferir as fotos dos profissionais. Recarregue a página.");
    setFotosProprias(
      Object.fromEntries(
        (fotos.data ?? []).flatMap((f) => {
          const url = urlDaFotoPropria(f.foto_propria);
          return url ? [[f.professional_id, url]] : [];
        }),
      ),
    );
    carga.gravar((data ?? []) as unknown as Professional[]);
    setLoading(false);
  }, [shop, iniciar, emVigor]);
  useEffect(() => {
    void load();
  }, [load]);

  /** Abre a pergunta de desativar; antes lê se algum serviço ficaria sem ninguém e põe o aviso na pergunta. */
  async function pedirDesativar(p: Professional) {
    if (!shop) return;
    const aviso = await confirmacaoDeServicosQueSomem(shop.id, p.id, false, (sit) =>
      sit.vinculos.filter((v) => v.professional_id === p.id).map((v) => v.service_id),
    );
    setADesativar({ profissional: p, aviso });
  }

  async function desativar(p: Professional) {
    if (!shop) return;
    await mudarAtivo(shop.id, p.id, false);
    toast.success("Profissional desativado");
    refazerAvisos();
    load();
  }

  async function reativar(p: Professional) {
    if (!shop || reativando) return;
    setReativando(p.id);
    try {
      await mudarAtivo(shop.id, p.id, true);
      toast.success("Profissional reativado");
      refazerAvisos();
      load();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível reativar o profissional."));
    } finally {
      setReativando(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Profissionais</h1>
          <p className="text-sm text-muted-foreground">
            {podeEditar
              ? "Cadastre quem atende no seu estabelecimento."
              : "Você pode desativar e reativar profissionais. Cadastrar e editar é com a dona ou a sócia."}
          </p>
          <Link
            to="/admin/horarios-da-equipe"
            className="inline-flex items-center text-sm text-primary underline any-pointer-coarse:min-h-11"
          >
            Dias e horas de cada um
          </Link>
        </div>
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) setEditing(null);
          }}
        >
          {podeEditar && (
            <DialogTrigger asChild>
              <Button onClick={() => setEditing(null)}>
                <Plus className="h-4 w-4 mr-1" /> Novo
              </Button>
            </DialogTrigger>
          )}
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editing ? "Editar profissional" : "Novo profissional"}</DialogTitle>
            </DialogHeader>
            <ProfessionalForm
              shopId={shop?.id ?? null}
              fuso={shop?.timezone ?? null}
              ramos={shop?.ramos}
              initial={editing}
              fotoPropria={editing ? (fotosProprias[editing.id] ?? null) : null}
              // a cada gravação, e não ao fechar: serviços ou foto podem falhar depois, com a janela já fechada
              onPersisted={() => {
                refazerAvisos();
                load();
              }}
              podeConectarGoogle={podeConectarGoogle}
              onSaved={() => {
                setOpen(false);
                setEditing(null);
                load();
              }}
            />
          </DialogContent>
        </Dialog>
      </div>

      {shop && <SaidasPedidas shopId={shop.id} fuso={relogioDaLoja(shop)} />}
      {donaOuSocia && shop && <GoogleDeQuemSaiu shopId={shop.id} />}

      {loading || lendoLoja ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : listaFalhou ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar os profissionais."
          onTentar={() => void load()}
        />
      ) : rows.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhum profissional cadastrado ainda.
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {rows.every((p) => !p.active) && (
            <Card role="status" className="col-span-full p-4 text-sm">
              <p className="font-medium">Ninguém está ativo para atender</p>
              <p className="text-muted-foreground">
                Para ativar, toque no lápis, marque “Ativo” e salve. Se o estabelecimento estiver em
                modo de leitura, escolha um plano antes.
              </p>
            </Card>
          )}
          {rows.map((p) => (
            <Card key={p.id} className="p-4">
              <div className="flex items-start gap-3">
                <div className="h-12 w-12 rounded-full bg-muted overflow-hidden flex items-center justify-center text-sm text-muted-foreground">
                  <ResponsiveImage
                    src={fotosProprias[p.id] ?? getBarberAvatar(p)}
                    alt={textoAlternativoDaFoto(p.name)}
                    width={48}
                    height={48}
                    onError={handleBarberAvatarError}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="flex-1 min-w-0 [overflow-wrap:anywhere]">
                  <div className="font-medium">{p.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {p.specialty ?? "—"}, Comissão {p.commission_pct}%
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {p.active ? "Ativo" : "Inativo"}
                  </div>
                  <Badge
                    variant="outline"
                    className={
                      p.user_id
                        ? "mt-2 border-status-sucesso/30 bg-status-sucesso-bg text-status-sucesso-fg"
                        : "mt-2 text-muted-foreground"
                    }
                  >
                    {p.user_id ? "Com acesso ao sistema" : "Sem acesso ao sistema"}
                  </Badge>
                </div>
                <div className="flex flex-col gap-1">
                  {podeEditar && (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Editar ${p.name}`}
                      onClick={() => {
                        setEditing(p);
                        setOpen(true);
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  )}
                  {p.active ? (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Desativar ${p.name}`}
                      onClick={() => void pedirDesativar(p)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  ) : (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Reativar ${p.name}`}
                      onClick={() => void reativar(p)}
                      disabled={reativando !== null}
                    >
                      {reativando === p.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <RotateCcw className="h-4 w-4" />
                      )}
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      <ConfirmarAcao
        aberto={aDesativar !== null}
        onFechar={() => setADesativar(null)}
        titulo={`Desativar ${aDesativar?.profissional.name ?? "o profissional"}?`}
        descricao={
          <DescricaoDeDesativar aviso={aDesativar?.aviso} abreAcessos={papel === "owner"} />
        }
        rotuloConfirmar="Desativar profissional"
        onConfirmar={() => desativar(aDesativar!.profissional)}
      />
    </div>
  );
}

/**
 * Muda só a situação do profissional, pela função do banco que aceita a dona, a sócia e a gerente
 * (migração 20261124003388). Recusa sempre vira erro com o motivo.
 */
async function mudarAtivo(shopId: string, professionalId: string, ativo: boolean) {
  const { error } = await supabase.rpc("brizu_ativar_profissional", {
    _shop_id: shopId,
    _professional_id: professionalId,
    _ativo: ativo,
  });
  if (!error) return;
  if (error.message.includes("LIMITE_DE_PROFISSIONAIS"))
    throw new ErroComMensagemPronta(
      "Seu plano já está no limite de profissionais ativos. Desative outro ou escolha um plano maior.",
    );
  throw error;
}

function ProfessionalForm({
  shopId,
  fuso,
  ramos,
  initial,
  fotoPropria,
  podeConectarGoogle,
  onSaved,
  onPersisted,
}: {
  shopId: string | null;
  /** shops.timezone da mesma loja */
  fuso: string | null;
  /** shops.ramos: de onde sai o exemplo da especialidade */
  ramos: string[] | null | undefined;
  initial: Professional | null;
  /** URL da foto que o próprio profissional pôs; com ela, a da gerência fica travada */
  fotoPropria: string | null;
  /** dona ou admin da loja: só eles conectam o Google Agenda de outra pessoa (null = carregando) */
  podeConectarGoogle: boolean | null;
  onSaved: () => void;
  /** o profissional foi gravado (mesmo que os vínculos ainda falhem): refaz os avisos do painel */
  onPersisted: () => void;
}) {
  const syncServices = useServerFn(syncProfessionalServices);
  const salvarValores = useServerFn(salvarValoresProprios);
  // preço e duração próprios, por serviço (sem a chave: em branco)
  const [proprios, setProprios] = useState<Record<string, ValoresDigitados>>({});
  const [propriosIniciais, setPropriosIniciais] = useState<Record<string, ValoresDigitados>>({});
  const [serviceOptions, setServiceOptions] = useState<ServiceOption[]>([]);
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>([]);
  const [servicesLoading, setServicesLoading] = useState(true);
  const [servicesError, setServicesError] = useState(false);
  // os serviços que o profissional tinha ao abrir o formulário: o que sai deles pode deixar serviço sem ninguém
  const [servicosIniciais, setServicosIniciais] = useState<string[]>([]);
  const [savedProfessionalId, setSavedProfessionalId] = useState<string | null>(
    initial?.id ?? null,
  );

  useEffect(() => {
    if (!shopId) return;
    let cancelled = false;
    async function loadServices() {
      setServicesLoading(true);
      setServicesError(false);
      const [servicesResult, assignmentsResult] = await Promise.all([
        supabase
          .from("services")
          .select("id, name, active, public_visible, price, duration_minutes, preco_tipo")
          .eq("shop_id", shopId!),
        initial
          ? supabase
              .from("professional_services")
              .select("service_id, price, duration_minutes")
              .eq("shop_id", shopId!)
              .eq("professional_id", initial.id)
          : Promise.resolve({
              data: [] as {
                service_id: string;
                price: number | null;
                duration_minutes: number | null;
              }[],
              error: null,
            }),
      ]);
      if (cancelled) return;
      if (servicesResult.error || assignmentsResult.error) {
        setServicesError(true);
      } else {
        setServiceOptions(servicesResult.data ?? []);
        const atuais = (assignmentsResult.data ?? []).map((row) => row.service_id);
        setSelectedServiceIds(atuais);
        setServicosIniciais(atuais);
        const digitados = Object.fromEntries(
          (assignmentsResult.data ?? []).map((v) => [v.service_id, paraDigitar(v)]),
        );
        setProprios(digitados);
        setPropriosIniciais(digitados);
      }
      setServicesLoading(false);
    }
    void loadServices();
    return () => {
      cancelled = true;
    };
  }, [shopId, initial]);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ProfessionalInput>({
    resolver: zodResolver(professionalSchema),
    defaultValues: {
      name: initial?.name ?? "",
      specialty: initial?.specialty ?? "",
      commission_pct: initial?.commission_pct ?? 50,
      active: initial?.active ?? true,
      user_id: initial?.user_id ?? "",
    },
  });

  // há conta ligada à ficha? (a agenda do Google só vale para quem entra no sistema)
  const [temConta, setTemConta] = useState(Boolean(initial?.user_id));
  const hasSystemAccess = temConta;

  // a pergunta "Salvar mesmo?" quando tirar um serviço ou desativar deixaria serviço sem ninguém
  const [pendente, setPendente] = useState<{ values: ProfessionalInput; aviso: string } | null>(
    null,
  );

  const [noLimite, setNoLimite] = useState(false);
  const [foto, setFoto] = useState<FotoEscolhida>(undefined);
  const [preparandoFoto, setPreparandoFoto] = useState(false);
  const salvarFoto = useServerFn(salvarFotoDoProfissional);

  async function onSubmit(values: ProfessionalInput) {
    if (!shopId || servicesLoading || servicesError) return;
    for (const s of serviceOptions) {
      const lido =
        selectedServiceIds.includes(s.id) && proprios[s.id] && lerDigitados(proprios[s.id]);
      if (lido && !lido.ok) {
        toast.error(`${s.name}: ${lido.erro}.`);
        return;
      }
    }
    // tirar um serviço ou desativar quem atende pode deixar serviço sem ninguém (some do agendamento e da Sofia):
    // pergunta antes de gravar qualquer coisa
    if (initial) {
      const retirou =
        (initial.active && !values.active) ||
        servicosIniciais.some((id) => !selectedServiceIds.includes(id));
      if (retirou) {
        const aviso = await confirmacaoDeServicosQueSomem(
          shopId,
          initial.id,
          values.active,
          () => selectedServiceIds,
        );
        if (aviso) {
          setPendente({ values, aviso });
          return;
        }
      }
    }
    await gravar(values);
  }

  async function gravar(values: ProfessionalInput) {
    if (!shopId) return;
    setNoLimite(false);
    // O acesso ao painel (conta ligada) NÃO passa por este formulário: ele não lê nem grava user_id, para não
    // soltar um convite feito na seção "Acesso" com um valor antigo.
    const payload = {
      shop_id: shopId,
      name: values.name,
      specialty: values.specialty || null,
      commission_pct: values.commission_pct,
      active: values.active,
    };
    const existingId = savedProfessionalId ?? initial?.id;
    const { data: professional, error } = existingId
      ? await supabase
          .from("professionals")
          .update(payload)
          .eq("id", existingId)
          .eq("shop_id", shopId)
          .select("id")
          .single()
      : await supabase.from("professionals").insert(payload).select("id").single();
    if (error || !professional) {
      const mensagem = mensagemDeErroParaTela(error, "Não foi possível salvar o profissional.");
      if (mensagem === AVISO_LIMITE_DE_PROFISSIONAIS) setNoLimite(true);
      else toast.error(mensagem);
      return;
    }
    setSavedProfessionalId(professional.id);
    // o profissional já está gravado: os avisos se refazem mesmo se os vínculos falharem logo abaixo
    onPersisted();
    try {
      await syncServices({
        data: {
          professionalId: professional.id,
          shopId,
          // só a diferença do que a pessoa mexeu neste formulário: não apaga vínculo que outra sessão criou
          serviceIds: selectedServiceIds.filter((id) => !servicosIniciais.includes(id)),
          removeServiceIds: servicosIniciais.filter((id) => !selectedServiceIds.includes(id)),
        },
      });
      // gravado: uma nova tentativa neste formulário parte daqui
      setServicosIniciais(selectedServiceIds);
      const valores = selectedServiceIds.flatMap((serviceId) => {
        const agora = proprios[serviceId] ?? SEM_VALOR_PROPRIO;
        // um vínculo refeito nesta gravação nasce sem valores: compara com o vazio
        const antes =
          (servicosIniciais.includes(serviceId) && propriosIniciais[serviceId]) ||
          SEM_VALOR_PROPRIO;
        if (agora.preco === antes.preco && agora.duracao === antes.duracao) return [];
        const lido = lerDigitados(agora);
        return lido.ok ? [{ serviceId, ...lido.valor }] : [];
      });
      if (valores.length > 0) {
        await salvarValores({ data: { professionalId: professional.id, shopId, valores } });
      }
      setPropriosIniciais(proprios);
      // de novo agora que os vínculos foram gravados (a primeira invalidação veio antes deles)
      onPersisted();
    } catch {
      // pode ter gravado parte: os avisos se refazem mesmo assim
      onPersisted();
      toast.error(
        "Profissional salvo, mas não foi possível gravar os serviços dele. Tente salvar novamente.",
      );
      return;
    }
    if (foto !== undefined) {
      try {
        await salvarFoto({
          data: { shopId, professionalId: professional.id, webpBase64: foto },
        });
        onPersisted();
      } catch (e) {
        const motivo = mensagemDeErroParaTela(e, "Tente de novo.");
        toast.error(`Profissional salvo, mas a foto não foi trocada. ${motivo}`);
        return;
      }
    }
    toast.success("Profissional e serviços salvos");
    onSaved();
  }

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      className="grid gap-5 max-h-[70vh] overflow-y-auto pr-1"
    >
      <fieldset className="grid gap-3">
        <legend className="text-sm font-semibold">Dados do profissional</legend>
        <div className="grid gap-1.5">
          <Label htmlFor="prof-name">Nome</Label>
          <Input id="prof-name" {...register("name")} />
          {errors.name && (
            <p role="alert" className="text-xs text-destructive">
              {errors.name.message}
            </p>
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="prof-specialty">Especialidade</Label>
          <Input
            id="prof-specialty"
            {...register("specialty")}
            placeholder={exemploDeServicos(ramos)}
          />
        </div>
        {fotoPropria ? (
          <div className="grid gap-1.5">
            <span className="text-sm font-medium leading-none">Foto</span>
            <div className="flex items-center gap-3">
              <img
                src={fotoPropria}
                alt={textoAlternativoDaFoto(initial?.name)}
                width={48}
                height={48}
                className="h-12 w-12 shrink-0 rounded-full object-cover"
              />
              <p className="text-xs text-muted-foreground">
                O profissional pôs a própria foto, e é ela que aparece. Só ele troca, em Meu perfil.
              </p>
            </div>
          </div>
        ) : (
          <CampoDeFoto
            id="prof-foto"
            rotulo="Foto (opcional)"
            ajuda="JPEG, PNG ou WebP, até 2 MB. A foto é recortada em quadrado."
            gravada={initial?.photo_url}
            mostrar={fotoDaGestao}
            escolhida={foto}
            aoEscolher={setFoto}
            preparar={prepararFotoDePerfil}
            aoPreparar={setPreparandoFoto}
            redonda
            desativado={isSubmitting}
          />
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="prof-commission">Comissão (%)</Label>
          <Input
            id="prof-commission"
            type="number"
            step="1"
            {...register("commission_pct", { valueAsNumber: true })}
          />
        </div>
        <label className="flex items-center gap-2 text-sm any-pointer-coarse:min-h-11">
          <input type="checkbox" {...register("active")} />
          Ativo
        </label>
      </fieldset>

      <fieldset className="grid gap-3 rounded-lg border p-4">
        <legend className="px-1 text-sm font-semibold">Serviços que atende</legend>
        <p className="text-xs text-muted-foreground">
          Vincule ao menos um serviço ativo e público para que este profissional apareça no
          agendamento.
        </p>
        {servicesLoading ? (
          <p role="status" className="text-sm text-muted-foreground">
            Carregando serviços…
          </p>
        ) : servicesError ? (
          <p role="alert" className="text-sm text-destructive">
            Não foi possível carregar os serviços. Feche e abra o formulário novamente.
          </p>
        ) : serviceOptions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Cadastre um serviço antes de vincular este profissional.
          </p>
        ) : (
          serviceOptions.map((service) => (
            <div key={service.id} className="grid gap-1">
              <label className="flex items-center gap-2 text-sm any-pointer-coarse:min-h-11">
                <input
                  type="checkbox"
                  checked={selectedServiceIds.includes(service.id)}
                  onChange={(event) =>
                    setSelectedServiceIds((current) =>
                      event.target.checked
                        ? [...current, service.id]
                        : current.filter((id) => id !== service.id),
                    )
                  }
                />
                {service.name}{" "}
                {!service.active || !service.public_visible ? "(inativo ou privado)" : ""}
              </label>
              {selectedServiceIds.includes(service.id) && (
                <ValoresProprios
                  servico={service}
                  valores={proprios[service.id] ?? SEM_VALOR_PROPRIO}
                  onMudar={(v) => setProprios((atuais) => ({ ...atuais, [service.id]: v }))}
                />
              )}
            </div>
          ))
        )}
      </fieldset>

      <fieldset className="grid gap-3 rounded-lg border p-4">
        <legend className="px-1 text-sm font-semibold">Acesso ao painel</legend>
        <p className="text-xs text-muted-foreground">
          Opcional. Um profissional pode atender e ter agenda sem nunca entrar no Brizu.
        </p>
        <AcessoDoProfissional
          shopId={shopId}
          professionalId={savedProfessionalId}
          professionalName={initial?.name ?? "o profissional"}
          onMudou={onPersisted}
          onTemConta={setTemConta}
        />
      </fieldset>

      {podeConectarGoogle && fuso && (
        <ProfessionalGoogleCalendar
          professionalId={initial?.id ?? null}
          professionalName={initial?.name ?? "Este profissional"}
          hasSystemAccess={hasSystemAccess}
          fuso={fuso}
        />
      )}

      {noLimite && (
        <p role="alert" className="text-sm text-destructive">
          {AVISO_LIMITE_DE_PROFISSIONAIS}{" "}
          <Link to="/planos" className="font-semibold underline">
            Ver planos
          </Link>
        </p>
      )}
      <Button
        type="submit"
        disabled={isSubmitting || preparandoFoto || servicesLoading || servicesError}
      >
        {isSubmitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
        Salvar
      </Button>
      <ConfirmarAcao
        aberto={pendente !== null}
        onFechar={() => setPendente(null)}
        titulo="Salvar mesmo assim?"
        descricao={pendente?.aviso ?? ""}
        rotuloConfirmar="Salvar mesmo assim"
        onConfirmar={() => gravar(pendente!.values)}
      />
    </form>
  );
}
