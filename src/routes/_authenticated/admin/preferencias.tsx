import { createFileRoute } from "@tanstack/react-router";
import { useId, useCallback, useEffect, useState } from "react";
import { Bell, Loader2, Save, Volume2, VolumeX, Mic, Store } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/preferencias")({
  head: () => ({ meta: [{ title: "Preferências pessoais — Brizu" }] }),
  component: PreferenciasPage,
});

type Prefs = {
  humanAlertSound: boolean;
  humanAlertVoice: boolean;
  notifyNewMessage: boolean;
  notifyAppointment: boolean;
  notifyReview: boolean;
};

const DEFAULTS: Prefs = {
  humanAlertSound: true,
  humanAlertVoice: true,
  notifyNewMessage: true,
  notifyAppointment: true,
  notifyReview: true,
};

type ShopOption = { id: string; name: string };

function PreferenciasPage() {
  const doRamo = useTextoDoRamo();
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);
  const [shops, setShops] = useState<ShopOption[]>([]);
  const [activeShopId, setActiveShopId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!user?.id) return;
    (async () => {
      setLoading(true);
      const [{ data: profile }, { data: memberships }] = await Promise.all([
        supabase
          .from("profiles")
          .select("notification_preferences")
          .eq("id", user.id)
          .maybeSingle(),
        supabase
          .from("shop_members")
          .select("shop_id, shops:shop_id ( id, name )")
          .eq("user_id", user.id)
          .order("created_at", { ascending: true }),
      ]);
      const np = (profile?.notification_preferences ?? {}) as Record<string, unknown>;
      setPrefs({ ...DEFAULTS, ...(np as Partial<Prefs>) });
      setActiveShopId(
        typeof np["active_shop_id"] === "string" ? (np["active_shop_id"] as string) : "",
      );

      const opts: ShopOption[] = [];
      for (const m of memberships ?? []) {
        const s = (m as { shops: { id: string; name: string } | null }).shops;
        if (s?.id) opts.push({ id: s.id, name: s.name });
      }
      setShops(opts);
      setLoading(false);
    })();
  }, [user?.id]);

  const update = useCallback(<K extends keyof Prefs>(k: K, v: Prefs[K]) => {
    setPrefs((p) => ({ ...p, [k]: v }));
  }, []);

  const save = useCallback(async () => {
    if (!user?.id) return;
    setSaving(true);
    const { data: cur } = await supabase
      .from("profiles")
      .select("notification_preferences")
      .eq("id", user.id)
      .maybeSingle();
    const curPrefs = (cur?.notification_preferences ?? {}) as Record<string, unknown>;
    const merged = { ...curPrefs, ...prefs, active_shop_id: activeShopId || null };
    const { error } = await supabase
      .from("profiles")
      .update({ notification_preferences: merged })
      .eq("id", user.id);
    setSaving(false);
    if (error) toast.error(mensagemDeErroParaTela(error));
    else toast.success("Preferências salvas e sincronizadas em todos os dispositivos");
  }, [user?.id, prefs, activeShopId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex items-center gap-2">
        <Bell className="h-5 w-5 text-primary" />
        <h1 className="text-2xl font-bold">Preferências pessoais</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        Estas preferências ficam vinculadas à sua conta e funcionam em qualquer dispositivo onde
        você fizer login.
      </p>

      {shops.length > 0 && (
        <Card className="p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Store className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-muted-foreground">Empresa ativa</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Define qual estabelecimento a Sofia e o painel admin usam quando você tem acesso a mais
            de um.
          </p>
          <div className="space-y-2">
            <Label className="text-sm">Selecionar empresa</Label>
            <Select
              value={activeShopId || "__none__"}
              onValueChange={(v) => setActiveShopId(v === "__none__" ? "" : v)}
            >
              <SelectTrigger aria-label="Empresa ativa">
                <SelectValue placeholder="Automática (mais antiga)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Automática (mais antiga)</SelectItem>
                {shops.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </Card>
      )}

      <Card className="p-5 space-y-5">
        <h2 className="text-sm font-semibold text-muted-foreground">
          Alertas de atendimento humano
        </h2>

        <PrefRow
          icon={
            prefs.humanAlertSound ? (
              <Volume2 className="h-4 w-4" />
            ) : (
              <VolumeX className="h-4 w-4" />
            )
          }
          title="Som de alerta"
          desc="Toca um beep ao receber novas solicitações e em cada escalonamento."
          checked={prefs.humanAlertSound}
          onChange={(v) => update("humanAlertSound", v)}
        />
        <PrefRow
          icon={<Mic className="h-4 w-4" />}
          title="Notificação por voz (pt-BR)"
          desc="Fala em voz alta o nome de quem solicitou atendimento."
          checked={prefs.humanAlertVoice}
          onChange={(v) => update("humanAlertVoice", v)}
        />
      </Card>

      <Card className="p-5 space-y-5">
        <h2 className="text-sm font-semibold text-muted-foreground">Notificações do sistema</h2>

        <PrefRow
          title="Novas mensagens no WhatsApp"
          desc={doRamo("Receber notificação quando chegar mensagem nova de um cliente.")}
          checked={prefs.notifyNewMessage}
          onChange={(v) => update("notifyNewMessage", v)}
        />
        <PrefRow
          title="Novos agendamentos"
          desc="Receber notificação quando um agendamento for criado, alterado ou cancelado."
          checked={prefs.notifyAppointment}
          onChange={(v) => update("notifyAppointment", v)}
        />
        <PrefRow
          title="Novas avaliações"
          desc={doRamo("Receber notificação quando um cliente deixar uma avaliação.")}
          checked={prefs.notifyReview}
          onChange={(v) => update("notifyReview", v)}
        />
      </Card>

      <div className="flex justify-end">
        <Button onClick={save} disabled={saving}>
          {saving ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Save className="h-4 w-4 mr-2" />
          )}
          Salvar preferências
        </Button>
      </div>
    </div>
  );
}

function PrefRow({
  icon,
  title,
  desc,
  checked,
  onChange,
}: {
  icon?: React.ReactNode;
  title: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const idDoTitulo = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex gap-3 min-w-0">
        {icon && <div className="mt-0.5 text-muted-foreground shrink-0">{icon}</div>}
        <div className="min-w-0">
          <Label id={idDoTitulo} className="text-sm font-medium">
            {title}
          </Label>
          <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>
        </div>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        aria-labelledby={idDoTitulo}
        className="shrink-0"
      />
    </div>
  );
}
