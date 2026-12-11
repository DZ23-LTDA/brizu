import { formatMoney } from "@/lib/format";
import { dataValida, instanteNaLoja } from "@/lib/shop-clock";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  ehConflitoGoogle,
  ehForaDoExpediente,
  mensagemDoAgendarComPacote,
  type RespostaAgendarComPacote,
} from "@/lib/agenda-acoes";
import {
  ConfirmarConflitoGoogle,
  type MotivoDoAviso,
} from "@/components/agenda/confirmar-conflito-google";
import { Button } from "@/components/ui/button";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { listClientPackagesForService } from "@/lib/packages.functions";
import { findOrCreateClientByPhone } from "@/lib/clients-quick-create";
import { formatPhone, normalizePhone } from "@/lib/format";

type ClientLite = { id: string; name: string };
/** Um agendamento rápido já validado, do jeito que vai ao banco (e se repete igual). */
type PedidoRapido = {
  /** abertura do diálogo em que o pedido nasceu (ver geracaoRef) */
  geracao: number;
  loja: string;
  profissional: string;
  servico: string;
  cliente: string;
  inicio: string;
  fim: string;
  preco: number;
  pacote: string | null;
  /** os avisos que a equipe já confirmou para ESTE pedido */
  confirmados: Record<MotivoDoAviso, boolean>;
};
type ServiceLite = { id: string; name: string; price: number; duration_minutes: number };
type PackageOption = {
  id: string;
  total_sessions: number;
  sessions_used: number;
  expires_at: string | null;
  status: string;
  service_packages: { name: string; service_ids?: string[] } | null;
};

export function QuickBookingDialog({
  open,
  onOpenChange,
  shopId,
  date,
  professionalId,
  startTime,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (b: boolean) => void;
  shopId: string | undefined;
  date: string;
  professionalId: string | null;
  startTime: string; // HH:MM
  onCreated: () => void;
}) {
  const [clients, setClients] = useState<ClientLite[]>([]);
  const [services, setServices] = useState<ServiceLite[]>([]);
  const [clientId, setClientId] = useState<string>("");
  const [newClientMode, setNewClientMode] = useState(false);
  const [newClientName, setNewClientName] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  const [serviceId, setServiceId] = useState<string>("");
  const [time, setTime] = useState<string>(startTime);
  const [saving, setSaving] = useState(false);
  // o banco pediu a confirmação de um aviso (agenda do Google ou fora do
  // expediente): a equipe decide; o pedido recusado fica guardado para repetir
  // IGUAL, com mais esse aviso confirmado
  const [pedeAviso, setPedeAviso] = useState<{ p: PedidoRapido; motivo: MotivoDoAviso } | null>(
    null,
  );
  // loja em vigor AGORA, conferida antes de repetir o pedido
  const lojaRef = useRef(shopId);
  lojaRef.current = shopId;
  // cada abertura (e cada troca de loja) é uma geração nova: a resposta de uma
  // chamada da abertura anterior que chegue atrasada não instala o aviso nesta, e
  // a confirmação só repete pedido da geração em vigor
  const geracaoRef = useRef(0);
  // fechar o diálogo ou trocar de loja esquece o aviso pendente
  useEffect(() => {
    geracaoRef.current += 1;
    setPedeAviso(null);
  }, [open, shopId]);
  const [packages, setPackages] = useState<PackageOption[]>([]);
  const [usePackageId, setUsePackageId] = useState<string>("");

  useEffect(() => {
    setTime(startTime);
  }, [startTime]);

  // o pacote nunca vem marcado de uma reserva anterior: o diálogo continua montado
  // entre aberturas e, com o mesmo cliente e serviço, a escolha antiga consumiria
  // outra sessão sem o operador escolher de novo (auditoria, rodada 5)
  useEffect(() => {
    setUsePackageId("");
  }, [open]);

  // clientes ou serviços que não carregaram: o diálogo diz, em vez de abrir com
  // as listas vazias como se a loja não tivesse nada (PLANO-BRIZU 2.3b)
  const [erroListas, setErroListas] = useState<{ clientes: boolean; servicos: boolean } | null>(
    null,
  );
  const [releitura, setReleitura] = useState(0);
  const [lendoListas, setLendoListas] = useState(false);

  // abrir de novo (ou trocar de loja) começa sem o aviso da abertura anterior;
  // o Tentar de novo NÃO apaga o aviso: ele fica, com o botão desabilitado,
  // até a releitura responder (PLANO-BRIZU 2.3g)
  useEffect(() => {
    setErroListas(null);
  }, [open, shopId]);

  useEffect(() => {
    if (!open || !shopId) return;
    let vivo = true;
    setLendoListas(true);
    // falha de rede (promessa rejeitada) conta como leitura que falhou
    const comoResposta = <T,>(p: PromiseLike<T>) =>
      Promise.resolve(p).catch(() => ({ data: null, error: { message: "falha de rede" } }));
    (async () => {
      const [c, s] = await Promise.all([
        comoResposta(
          supabase
            .from("clients")
            .select("id, name")
            .eq("shop_id", shopId)
            .order("name")
            .limit(200),
        ),
        comoResposta(
          supabase
            .from("services")
            .select("id, name, price, duration_minutes")
            .eq("shop_id", shopId)
            .eq("active", true)
            .order("name"),
        ),
      ]);
      if (!vivo) return;
      setLendoListas(false);
      setErroListas(
        c.error || s.error ? { clientes: Boolean(c.error), servicos: Boolean(s.error) } : null,
      );
      setClients((c.data ?? []) as unknown as ClientLite[]);
      setServices((s.data ?? []) as unknown as ServiceLite[]);
    })();
    return () => {
      vivo = false;
      setLendoListas(false);
    };
  }, [open, shopId, releitura]);

  // Carrega pacotes ativos do cliente que cobrem o serviço escolhido
  useEffect(() => {
    setUsePackageId("");
    setPackages([]);
    if (!shopId || !clientId || !serviceId) return;
    (async () => {
      try {
        const rows = await listClientPackagesForService({
          data: { shopId, clientId, serviceId },
        });
        setPackages((rows ?? []) as PackageOption[]);
      } catch {
        setPackages([]);
      }
    })();
  }, [shopId, clientId, serviceId]);

  async function save() {
    if (!shopId || !serviceId || !professionalId) {
      toast.error("Selecione serviço e profissional.");
      return;
    }
    // dia, hora e serviço validados ANTES de qualquer gravação (criar cliente, reservar)
    if (!dataValida(date) || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) {
      toast.error("Escolha um dia e um horário válidos.");
      return;
    }
    if (!services.some((s) => s.id === serviceId)) {
      toast.error("Selecione serviço e profissional.");
      return;
    }
    // a abertura em que ESTE pedido nasceu, capturada antes de qualquer espera
    const geracao = geracaoRef.current;
    let effectiveClientId = clientId;
    if (newClientMode) {
      try {
        setSaving(true);
        const res = await findOrCreateClientByPhone({
          shopId,
          name: newClientName,
          phone: newClientPhone,
        });
        // fechou ou trocou de loja durante o cadastro: o pedido desta abertura
        // não segue (a ficha cadastrada fica; nenhum agendamento é tentado)
        if (geracao !== geracaoRef.current) {
          setSaving(false);
          return;
        }
        effectiveClientId = res.id;
        setClients((prev) =>
          prev.some((c) => c.id === res.id) ? prev : [{ id: res.id, name: res.name }, ...prev],
        );
        setClientId(res.id);
        setNewClientMode(false);
        if (res.reused) toast.info("Cliente já existia nesta loja e foi reutilizado.");
      } catch (e) {
        setSaving(false);
        toast.error((e as Error).message);
        return;
      }
    }
    if (!effectiveClientId) {
      setSaving(false);
      toast.error("Selecione ou cadastre um cliente.");
      return;
    }
    const svc = services.find((s) => s.id === serviceId);
    if (!svc) {
      setSaving(false);
      return;
    }
    // hora escolhida no relógio da loja (validada no início da gravação)
    const start = instanteNaLoja(date, time);
    const end = new Date(start.getTime() + svc.duration_minutes * 60000);
    await gravar({
      geracao,
      loja: shopId,
      profissional: professionalId,
      servico: serviceId,
      cliente: effectiveClientId,
      inicio: start.toISOString(),
      fim: end.toISOString(),
      preco: svc.price,
      pacote: usePackageId || null,
      confirmados: { google: false, expediente: false },
    });
  }

  /**
   * Grava um pedido já validado. `p.confirmados`: os avisos que a equipe já viu e
   * confirmou (agenda do Google do profissional, decisão E1, 20261124002320; fora do
   * expediente da loja, decisão E2, 20261124002370); a repetição usa o MESMO pedido
   * que foi recusado, nunca o que estiver nos campos agora.
   */
  async function gravar(p: PedidoRapido) {
    setSaving(true);
    // o banco pediu confirmação de um aviso ainda não confirmado: pergunta (nada
    // gravado; com pacote, a sessão não foi gasta), se a abertura ainda é a atual
    const pedeConfirmacao = (code: string | null | undefined): boolean => {
      const motivo: MotivoDoAviso | null = ehForaDoExpediente(code)
        ? "expediente"
        : ehConflitoGoogle(code)
          ? "google"
          : null;
      if (!motivo || p.confirmados[motivo]) return false;
      if (p.geracao === geracaoRef.current) setPedeAviso({ p, motivo });
      return true;
    };
    let createdId: string | null = null;
    if (p.pacote) {
      /*
       * Com pacote: brizu_agendar_com_pacote (migração 20261124001940) cria o
       * atendimento (preço 0) E consome a sessão do pacote numa transação só — os dois
       * ou nenhum. Antes eram três chamadas (criar, consumir, "voltar o preço"), e o
       * consumo nem tinha permissão: todo agendamento com pacote virava cobrança cheia.
       * Falha de rede aqui não deixa estado pela metade: ou foi tudo, ou nada.
       */
      let r: RespostaAgendarComPacote;
      try {
        const { data, error } = await supabase.rpc("brizu_agendar_com_pacote", {
          _shop_id: p.loja,
          _professional_id: p.profissional,
          _service_id: p.servico,
          _client_id: p.cliente,
          _starts_at: p.inicio,
          _ends_at: p.fim,
          _client_package_id: p.pacote,
          _confirmar_google: p.confirmados.google,
          _confirmar_expediente: p.confirmados.expediente,
        });
        if (error || !data) throw error ?? new Error("resposta vazia");
        r = data as RespostaAgendarComPacote;
      } catch {
        setSaving(false);
        toast.error(
          "Não deu para confirmar o agendamento com pacote. Confira na agenda antes de tentar de novo.",
        );
        // a resposta pode ter se perdido DEPOIS de gravado (atendimento criado e
        // sessão gasta): fecha e recarrega a agenda em vez de deixar "Salvar" pronto
        // para repetir e gastar outra sessão (auditoria, rodada 8)
        onOpenChange(false);
        onCreated();
        return;
      }
      if (!r.ok) {
        setSaving(false);
        if (pedeConfirmacao(r.code)) return;
        toast.error(mensagemDoAgendarComPacote(r.code));
        return;
      }
      createdId = r.appointment_id;
      toast.success(`Agendamento criado pelo pacote. Sessões restantes: ${r.sessions_left}`);
    } else {
      const { bookAppointmentAdmin } = await import("@/lib/booking-admin.functions");
      let row: {
        ok: boolean;
        appointment_id: string | null;
        error: string | null;
        ate?: string | null;
      } | null = null;
      let error: { message: string } | null = null;
      try {
        row = await bookAppointmentAdmin({
          data: {
            shop_id: p.loja,
            professional_id: p.profissional,
            service_id: p.servico,
            client_id: p.cliente,
            starts_at: p.inicio,
            ends_at: p.fim,
            price: p.preco,
            notes: null,
            confirmar_google: p.confirmados.google,
            confirmar_expediente: p.confirmados.expediente,
          },
        });
      } catch (e) {
        error = { message: e instanceof Error ? e.message : "internal_error" };
      }
      if (error || !row || row.ok !== true) {
        setSaving(false);
        if (!error && pedeConfirmacao(row?.error)) return;
        toast.error(
          mensagemDoAgendarComPacote(row?.error ?? error?.message ?? "internal_error", row?.ate),
        );
        return;
      }
      createdId = row.appointment_id;
      toast.success("Agendamento criado");
    }
    setSaving(false);
    if (createdId) {
      try {
        const { syncAppointmentToGoogle } = await import("@/lib/google-calendar.functions");
        void syncAppointmentToGoogle({ data: { appointmentId: createdId } }).catch(() => {});
      } catch {
        /* ignore */
      }
      try {
        const { notifyBookingForConversion } =
          await import("@/lib/sofia-sales-conversion.functions");
        void notifyBookingForConversion({
          data: {
            shopId: p.loja,
            customerId: p.cliente,
            bookingCreatedAtIso: new Date().toISOString(),
            source: "admin_quick_booking",
          },
        }).catch(() => {});
      } catch {
        /* ignore */
      }
      try {
        // O conteúdo da notificação é montado no servidor a partir do registro real.
        const { notifyAppointmentFn } = await import("@/lib/push.functions");
        void notifyAppointmentFn({
          data: {
            shopId: p.loja,
            appointmentId: createdId,
            kind: "created",
          },
        }).catch(() => {});
      } catch {
        /* ignore */
      }
    }
    onOpenChange(false);
    onCreated();
  }

  // liga cada rótulo ao seu campo: sem isso o leitor de tela anuncia só "caixa"
  const idCampo = useId();
  // o diálogo é aberto por botões da Agenda, sem DialogTrigger: sem guardar quem
  // abriu, ao fechar o foco ia para o início da página
  const quemAbriu = useRef<Element | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onOpenAutoFocus={() => {
          quemAbriu.current = document.activeElement;
        }}
        onCloseAutoFocus={(evento) => {
          // botão que saiu da tela: nada a devolver, o diálogo fecha como antes
          if (!(quemAbriu.current instanceof HTMLElement) || !quemAbriu.current.isConnected) return;
          evento.preventDefault();
          quemAbriu.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Novo agendamento</DialogTitle>
        </DialogHeader>
        {erroListas && (
          <AvisoDeErro
            mensagem={`Não foi possível carregar ${
              erroListas.clientes && erroListas.servicos
                ? "os clientes e os serviços"
                : erroListas.clientes
                  ? "os clientes"
                  : "os serviços"
            } da loja.`}
            onTentar={() => {
              // desabilita já no clique: um toque duplo não dispara duas releituras
              setLendoListas(true);
              setReleitura((n) => n + 1);
            }}
            tentando={lendoListas}
          />
        )}
        <div className="space-y-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-horario`}>Horário</Label>
            <Input
              id={`${idCampo}-horario`}
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              step={900}
            />
          </div>
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              {/* no cadastro novo não há a lista: o rótulo não aponta para nada */}
              <Label htmlFor={newClientMode ? undefined : `${idCampo}-cliente`}>Cliente</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setNewClientMode((v) => !v);
                  if (!newClientMode) setClientId("");
                }}
              >
                {newClientMode ? "Selecionar existente" : "+ Cadastrar novo"}
              </Button>
            </div>
            {newClientMode ? (
              <div className="grid gap-2 rounded-md border border-primary/30 bg-primary/5 p-3">
                <div className="grid gap-1.5">
                  <Label className="text-xs" htmlFor={`${idCampo}-nome`}>
                    Nome
                  </Label>
                  <Input
                    id={`${idCampo}-nome`}
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    placeholder="Nome completo"
                    autoFocus
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs" htmlFor={`${idCampo}-telefone`}>
                    Telefone
                  </Label>
                  <Input
                    id={`${idCampo}-telefone`}
                    value={newClientPhone}
                    onChange={(e) => setNewClientPhone(formatPhone(e.target.value))}
                    placeholder="(11) 91234-5678"
                    inputMode="tel"
                  />
                  <p className="text-xs text-muted-foreground">
                    {normalizePhone(newClientPhone).length >= 10
                      ? "Telefone OK"
                      : "Inclua DDD + número"}
                  </p>
                </div>
              </div>
            ) : (
              <Select value={clientId} onValueChange={setClientId}>
                <SelectTrigger id={`${idCampo}-cliente`}>
                  <SelectValue placeholder="Selecione..." />
                </SelectTrigger>
                <SelectContent>
                  {clients.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-servico`}>Serviço</Label>
            <Select value={serviceId} onValueChange={setServiceId}>
              <SelectTrigger id={`${idCampo}-servico`}>
                <SelectValue placeholder="Selecione..." />
              </SelectTrigger>
              <SelectContent>
                {services.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}, {s.duration_minutes}min, {formatMoney(s.price)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {packages.length > 0 && (
            <div className="grid gap-1.5 rounded-md border border-primary/30 bg-primary/5 p-3">
              <Label htmlFor={`${idCampo}-pacote`}>Usar sessão de pacote? (zera o preço)</Label>
              <Select
                value={usePackageId || "none"}
                onValueChange={(v) => setUsePackageId(v === "none" ? "" : v)}
              >
                <SelectTrigger id={`${idCampo}-pacote`}>
                  <SelectValue placeholder="Não usar pacote" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">
                    Não usar pacote (cobrar{" "}
                    {formatMoney(services.find((s) => s.id === serviceId)?.price ?? 0)})
                  </SelectItem>
                  {packages.map((p) => {
                    const left = p.total_sessions - p.sessions_used;
                    const name = p.service_packages?.name ?? "Pacote";
                    return (
                      <SelectItem key={p.id} value={p.id}>
                        {name} ({left}/{p.total_sessions} restantes)
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              {usePackageId &&
                (() => {
                  const p = packages.find((x) => x.id === usePackageId);
                  if (!p) return null;
                  const left = p.total_sessions - p.sessions_used;
                  const afterUse = left - 1;
                  return (
                    <p className="text-xs text-muted-foreground">
                      Esta reserva consumirá 1 sessão. Restarão <strong>{afterUse}</strong> de{" "}
                      {p.total_sessions} após confirmar.
                    </p>
                  );
                })()}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          {/* sem argumento: o evento do clique não pode virar uma confirmação */}
          <Button onClick={() => void save()} disabled={saving}>
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmarConflitoGoogle
        aberto={pedeAviso !== null}
        acao="marcar"
        motivo={pedeAviso?.motivo}
        lojaId={pedeAviso?.p.loja}
        onCancelar={() => setPedeAviso(null)}
        onConfirmar={() => {
          const aviso = pedeAviso;
          setPedeAviso(null);
          if (!aviso) return;
          const { p, motivo } = aviso;
          if (!open || lojaRef.current !== p.loja || p.geracao !== geracaoRef.current) {
            toast.error("A loja mudou no meio da operação. O agendamento não foi criado.");
            return;
          }
          // o MESMO pedido, com mais este aviso confirmado
          void gravar({ ...p, confirmados: { ...p.confirmados, [motivo]: true } });
        }}
      />
    </Dialog>
  );
}
