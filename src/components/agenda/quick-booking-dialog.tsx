import { formatMoney } from "@/lib/format";
import { dataValida, instanteNaLoja } from "@/lib/shop-clock";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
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
import { listClientPackagesForService, consumePackageSession } from "@/lib/packages.functions";
import { findOrCreateClientByPhone } from "@/lib/clients-quick-create";
import { formatPhone, normalizePhone } from "@/lib/format";

type ClientLite = { id: string; name: string };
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
  const [packages, setPackages] = useState<PackageOption[]>([]);
  const [usePackageId, setUsePackageId] = useState<string>("");

  useEffect(() => {
    setTime(startTime);
  }, [startTime]);

  useEffect(() => {
    if (!open || !shopId) return;
    (async () => {
      const [c, s] = await Promise.all([
        supabase.from("clients").select("id, name").eq("shop_id", shopId).order("name").limit(200),
        supabase
          .from("services")
          .select("id, name, price, duration_minutes")
          .eq("shop_id", shopId)
          .eq("active", true)
          .order("name"),
      ]);
      setClients((c.data ?? []) as unknown as ClientLite[]);
      setServices((s.data ?? []) as unknown as ServiceLite[]);
    })();
  }, [open, shopId]);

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
    let effectiveClientId = clientId;
    if (newClientMode) {
      try {
        setSaving(true);
        const res = await findOrCreateClientByPhone({
          shopId,
          name: newClientName,
          phone: newClientPhone,
        });
        effectiveClientId = res.id;
        setClients((prev) =>
          prev.some((c) => c.id === res.id) ? prev : [{ id: res.id, name: res.name }, ...prev],
        );
        setClientId(res.id);
        setNewClientMode(false);
        if (res.reused) toast.info("Cliente já existia neste shop — reutilizado.");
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
    setSaving(true);
    // hora escolhida no relógio da loja (validada no início da gravação)
    const start = instanteNaLoja(date, time);
    const end = new Date(start.getTime() + svc.duration_minutes * 60000);
    const usingPackage = !!usePackageId;
    const finalPrice = usingPackage ? 0 : svc.price;
    const { bookAppointmentAdmin } = await import("@/lib/booking-admin.functions");
    let row: { ok: boolean; appointment_id: string | null; error: string | null } | null = null;
    let error: { message: string } | null = null;
    try {
      row = await bookAppointmentAdmin({
        data: {
          shop_id: shopId,
          professional_id: professionalId,
          service_id: serviceId,
          client_id: effectiveClientId,
          starts_at: start.toISOString(),
          ends_at: end.toISOString(),
          price: finalPrice,
          notes: usingPackage ? "Pago via pacote (sessão consumida)" : null,
        },
      });
    } catch (e) {
      error = { message: e instanceof Error ? e.message : "internal_error" };
    }
    if (error || !row || row.ok !== true) {
      setSaving(false);
      const code = row?.error ?? error?.message ?? "internal_error";
      const friendly =
        code === "slot_taken"
          ? "Horário em conflito com outro agendamento."
          : code === "blocked"
            ? "Esse horário está bloqueado na agenda."
            : code === "invalid_time" || code === "invalid_date"
              ? "Data ou horário inválidos."
              : code === "not_authorized"
                ? "Você não tem permissão para agendar nessa loja."
                : code;
      toast.error(friendly);
      return;
    }
    const createdId = row.appointment_id;
    if (usingPackage) {
      try {
        const r = await consumePackageSession({ data: { clientPackageId: usePackageId } });
        toast.success(`Agendamento criado. Sessões restantes: ${r.sessionsLeft}`);
      } catch (e) {
        if (createdId) {
          await supabase
            .from("appointments")
            .update({ price: svc.price, notes: `Pacote não aplicado: ${(e as Error).message}` })
            .eq("id", createdId);
        }
        toast.error(
          `Pacote não aplicado (${(e as Error).message}). Cobrança voltou para ${formatMoney(svc.price)}.`,
        );
      }
    } else {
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
            shopId,
            customerId: effectiveClientId,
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
            shopId,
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Novo agendamento</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid gap-1.5">
            <Label>Horário</Label>
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} step={900} />
          </div>
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label>Cliente</Label>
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
                  <Label className="text-xs">Nome</Label>
                  <Input
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    placeholder="Nome completo"
                    autoFocus
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label className="text-xs">Telefone</Label>
                  <Input
                    value={newClientPhone}
                    onChange={(e) => setNewClientPhone(formatPhone(e.target.value))}
                    placeholder="(11) 91234-5678"
                    inputMode="tel"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {normalizePhone(newClientPhone).length >= 10
                      ? "Telefone OK"
                      : "Inclua DDD + número"}
                  </p>
                </div>
              </div>
            ) : (
              <Select value={clientId} onValueChange={setClientId}>
                <SelectTrigger>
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
            <Label>Serviço</Label>
            <Select value={serviceId} onValueChange={setServiceId}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione..." />
              </SelectTrigger>
              <SelectContent>
                {services.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name} · {s.duration_minutes}min · {formatMoney(s.price)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {packages.length > 0 && (
            <div className="grid gap-1.5 rounded-md border border-primary/30 bg-primary/5 p-3">
              <Label>Usar sessão de pacote? (zera o preço)</Label>
              <Select
                value={usePackageId || "none"}
                onValueChange={(v) => setUsePackageId(v === "none" ? "" : v)}
              >
                <SelectTrigger>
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
                        {name} — {left}/{p.total_sessions} restantes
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
          <Button onClick={save} disabled={saving}>
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
