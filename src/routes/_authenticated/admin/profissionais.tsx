import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getBarberAvatar, handleBarberAvatarError } from "@/lib/conteudo/default-images";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { useCallback, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AvisoDeErro } from "@/components/aviso-de-erro";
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
import { chaveDeVinculos } from "@/hooks/use-servicos-sem-profissional";
import { syncProfessionalServices } from "@/lib/loja/professionals-core.functions";
import { textoAlternativoDaFoto } from "@/lib/conta/foto-de-perfil";
import { urlDaFotoPropria } from "@/lib/conta/foto-de-perfil-url";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { lerSituacaoDeVinculos } from "@/lib/loja/ler-vinculos-de-servicos";
import {
  AVISO_DE_CONFERENCIA_FALHOU,
  avisoDeServicosQueSomem,
  servicosQueFicariamSoltos,
} from "@/lib/loja/servicos-sem-profissional";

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
  const podeConectarGoogle = papelIndefinido ? null : papel === "owner" || papel === "admin";
  // profissionais presos à loja que os carregou (troca de loja não mostra os da anterior)
  const {
    dados: rows,
    iniciar,
    emVigor,
  } = useDadosDaLoja<Professional[]>(shop?.id ?? null, SEM_PROFISSIONAIS);
  const cliente = useQueryClient();
  // gravou profissional ou vínculo: o aviso de "serviço sem ninguém" do painel e do Início se refaz
  const refazerAvisos = useCallback(() => {
    void cliente.invalidateQueries({ queryKey: chaveDeVinculos(shop?.id) });
    void cliente.invalidateQueries({ queryKey: ["shop-readiness", shop?.id] });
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

  async function remove(id: string) {
    if (!shop) return;
    // desativar quem é o único a atender um serviço o tira do agendamento: avisa antes
    const aviso = await confirmacaoDeServicosQueSomem(shop.id, id, false, (sit) =>
      sit.vinculos.filter((v) => v.professional_id === id).map((v) => v.service_id),
    );
    if (
      !confirm(
        `Desativar este profissional? O histórico será preservado.${aviso ? ` ${aviso}` : ""}`,
      )
    )
      return;
    const { error } = await supabase
      .from("professionals")
      .update({ active: false })
      .eq("id", id)
      .eq("shop_id", shop.id);
    if (error) toast.error(mensagemDeErroParaTela(error));
    else {
      toast.success("Profissional desativado");
      refazerAvisos();
      load();
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Profissionais</h1>
          <p className="text-sm text-muted-foreground">Cadastre quem atende na sua empresa.</p>
        </div>
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) setEditing(null);
          }}
        >
          <DialogTrigger asChild>
            <Button onClick={() => setEditing(null)}>
              <Plus className="h-4 w-4 mr-1" /> Novo
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editing ? "Editar profissional" : "Novo profissional"}</DialogTitle>
            </DialogHeader>
            <ProfessionalForm
              shopId={shop?.id ?? null}
              initial={editing}
              fotoPropria={editing ? (fotosProprias[editing.id] ?? null) : null}
              onPersisted={refazerAvisos}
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
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Desativar ${p.name}`}
                    onClick={() => remove(p.id)}
                    disabled={!p.active}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function ProfessionalForm({
  shopId,
  initial,
  fotoPropria,
  podeConectarGoogle,
  onSaved,
  onPersisted,
}: {
  shopId: string | null;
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
        supabase.from("services").select("id, name, active, public_visible").eq("shop_id", shopId!),
        initial
          ? supabase
              .from("professional_services")
              .select("service_id")
              .eq("shop_id", shopId!)
              .eq("professional_id", initial.id)
          : Promise.resolve({
              data: [] as { service_id: string }[],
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
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ProfessionalInput>({
    resolver: zodResolver(professionalSchema),
    defaultValues: {
      name: initial?.name ?? "",
      specialty: initial?.specialty ?? "",
      photo_url: initial?.photo_url ?? "",
      commission_pct: initial?.commission_pct ?? 50,
      active: initial?.active ?? true,
      user_id: initial?.user_id ?? "",
    },
  });

  const userId = watch("user_id");
  const hasSystemAccess = Boolean(userId && userId.trim());

  async function onSubmit(values: ProfessionalInput) {
    if (!shopId || servicesLoading || servicesError) return;
    // Acesso ao sistema é opcional: string vazia grava null e NÃO cria usuário
    // nem membership automaticamente.
    const payload = {
      shop_id: shopId,
      name: values.name,
      specialty: values.specialty || null,
      photo_url: values.photo_url || null,
      commission_pct: values.commission_pct,
      active: values.active,
      user_id: values.user_id ? values.user_id : null,
    };
    // tirar um serviço ou desativar quem atende pode deixar serviço sem ninguém (some do agendamento e da Sofia):
    // confirma antes de gravar qualquer coisa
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
        if (aviso && !confirm(`${aviso} Salvar mesmo?`)) return;
      }
    }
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
      toast.error(mensagemDeErroParaTela(error, "Não foi possível salvar o profissional."));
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
      // de novo agora que os vínculos foram gravados (a primeira invalidação veio antes deles)
      onPersisted();
    } catch {
      // pode ter gravado parte: os avisos se refazem mesmo assim
      onPersisted();
      toast.error(
        "Profissional salvo, mas não foi possível vincular os serviços. Tente salvar novamente.",
      );
      return;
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
          <Input id="prof-specialty" {...register("specialty")} placeholder="Corte, barba, etc." />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="prof-photo">URL da foto (opcional)</Label>
          {fotoPropria ? (
            <div className="flex items-center gap-3">
              <img
                src={fotoPropria}
                alt={textoAlternativoDaFoto(initial?.name)}
                width={48}
                height={48}
                className="h-12 w-12 shrink-0 rounded-full object-cover"
              />
              <p id="prof-photo-ajuda" className="text-xs text-muted-foreground">
                O profissional pôs a própria foto, e é ela que aparece. Só ele troca, em Meu perfil.
              </p>
            </div>
          ) : null}
          {/* readOnly, não disabled: disabled faria o formulário gravar photo_url vazia */}
          <Input
            id="prof-photo"
            {...register("photo_url")}
            placeholder="https://..."
            readOnly={Boolean(fotoPropria)}
            aria-describedby={fotoPropria ? "prof-photo-ajuda" : undefined}
          />
        </div>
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
            <label
              key={service.id}
              className="flex items-center gap-2 text-sm any-pointer-coarse:min-h-11"
            >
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
          ))
        )}
      </fieldset>

      <fieldset className="grid gap-3 rounded-lg border p-4">
        <legend className="px-1 text-sm font-semibold">Acesso ao sistema</legend>
        <p className="text-xs text-muted-foreground">
          Opcional. Um profissional pode atender e ter agenda sem nunca entrar no Brizu. Salvar este
          formulário não cria conta de usuário.
        </p>
        <Badge
          variant="outline"
          className={
            hasSystemAccess
              ? "w-fit border-status-sucesso/30 bg-status-sucesso-bg text-status-sucesso-fg"
              : "w-fit text-muted-foreground"
          }
        >
          {hasSystemAccess ? "Com acesso ao sistema" : "Sem acesso ao sistema"}
        </Badge>
        <div className="grid gap-1.5">
          <Label htmlFor="prof-user-id">ID do usuário Brizu (deixe vazio para sem acesso)</Label>
          <Input
            id="prof-user-id"
            {...register("user_id")}
            placeholder="00000000-0000-0000-0000-000000000000"
            aria-describedby="prof-user-id-help"
          />
          <p id="prof-user-id-help" className="text-xs text-muted-foreground">
            Vincula um login já existente. Remover o valor apenas desvincula o acesso; o
            profissional e o histórico continuam intactos.
          </p>
          {errors.user_id && (
            <p role="alert" className="text-xs text-destructive">
              {errors.user_id.message}
            </p>
          )}
        </div>
      </fieldset>

      {podeConectarGoogle === null ? null : podeConectarGoogle ? (
        <ProfessionalGoogleCalendar
          professionalId={initial?.id ?? null}
          professionalName={initial?.name ?? "Este profissional"}
          hasSystemAccess={hasSystemAccess}
        />
      ) : (
        <p className="rounded-md border border-border p-3 text-sm text-muted-foreground">
          Google Agenda: só a dona ou o admin da loja conecta a agenda de outra pessoa, porque os
          horários vão com o nome e o telefone dos clientes. O próprio profissional pode conectar a
          dele no perfil.
        </p>
      )}

      <Button type="submit" disabled={isSubmitting || servicesLoading || servicesError}>
        {isSubmitting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
        Salvar
      </Button>
    </form>
  );
}
