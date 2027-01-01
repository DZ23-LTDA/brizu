import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { SimpleCrud } from "@/components/admin/simple-crud";
import { moneyCents } from "@/components/admin/simple-crud-format";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";

export const Route = createFileRoute("/_authenticated/admin/pacotes")({
  component: PacotesPage,
});

function PacotesPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const [services, setServices] = useState<Array<{ id: string; name: string }>>([]);
  const [loadingServices, setLoadingServices] = useState(true);
  const [serviceError, setServiceError] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!shop?.id) {
      setServices([]);
      setLoadingServices(false);
      return;
    }
    let cancelled = false;
    setLoadingServices(true);
    setServiceError(false);
    void (async () => {
      try {
        const all: Array<{ id: string; name: string }> = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await supabase
            .from("services")
            .select("id,name")
            .eq("shop_id", shop.id)
            .eq("active", true)
            .order("name", { ascending: true })
            .range(from, from + 999);
          if (error) throw error;
          all.push(...(data ?? []));
          if ((data?.length ?? 0) < 1000) break;
        }
        if (!cancelled) setServices(all);
      } catch {
        if (!cancelled) {
          setServiceError(true);
          setServices([]);
        }
      } finally {
        if (!cancelled) setLoadingServices(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reload, shop?.id]);

  const serviceOptions = useMemo(
    () => services.map((service) => ({ value: service.id, label: service.name })),
    [services],
  );

  if (loadingServices) return <Skeleton className="h-64 w-full" />;
  if (serviceError) {
    return (
      <Card className="p-8 text-center space-y-3" role="alert">
        <p className="text-sm text-muted-foreground">
          Não foi possível carregar os serviços do pacote.
        </p>
        <Button variant="outline" onClick={() => setReload((value) => value + 1)}>
          Tentar novamente
        </Button>
      </Card>
    );
  }

  return (
    <SimpleCrud
      title="Pacotes"
      description="Combos de serviços com preço fechado e validade."
      table="service_packages"
      fields={[
        { name: "name", label: "Nome", type: "text", required: true },
        { name: "description", label: "Descrição", type: "textarea" },
        {
          name: "service_ids",
          label: "Serviços inclusos",
          type: "multiselect",
          options: serviceOptions,
          required: true,
        },
        { name: "price_cents", label: "Preço (R$)", type: "money_cents", required: true },
        { name: "total_sessions", label: "Sessões inclusas", type: "number", required: true },
        { name: "validity_days", label: "Validade (dias)", type: "number" },
        {
          name: "intervalo_minimo_dias",
          label: "Intervalo mínimo entre sessões (dias, de 1 a 365; vazio não exige)",
          type: "number",
        },
        { name: "active", label: "Ativo", type: "boolean" },
      ]}
      columns={[
        { key: "name", label: "Nome" },
        { key: "price_cents", label: "Preço", render: (v) => moneyCents(v) },
        { key: "total_sessions", label: "Sessões" },
        {
          key: "service_ids",
          label: "Serviços",
          render: (value) => `${Array.isArray(value) ? value.length : 0} incluído(s)`,
        },
        { key: "validity_days", label: "Validade" },
        { key: "intervalo_minimo_dias", label: "Intervalo (dias)" },
        { key: "active", label: "Ativo" },
      ]}
    />
  );
}
