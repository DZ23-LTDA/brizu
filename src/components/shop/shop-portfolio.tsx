import { useEffect, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";

type PortfolioItem = {
  id: string;
  title: string | null;
  description: string | null;
  before_url: string;
  after_url: string;
  is_featured: boolean;
  professional: { name: string } | null;
  service: { name: string } | null;
};

export function ShopPortfolio({ shopId }: { shopId: string }) {
  const [items, setItems] = useState<PortfolioItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = (await supabase
        .from("shop_portfolio" as never)
        .select(
          "id,title,description,before_url,after_url,is_featured,professional:public_professionals(name),service:public_services(name)",
        )
        .eq("shop_id", shopId)
        .order("is_featured", { ascending: false })
        .order("sort_order", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(24)) as { data: PortfolioItem[] | null };
      if (cancelled) return;
      setItems(data ?? []);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  if (loading)
    return <Loader2 className="h-5 w-5 animate-spin mx-auto my-8 text-muted-foreground" />;
  if (items.length === 0) {
    return (
      <Card className="p-6 text-center text-sm text-muted-foreground">
        Nenhum trabalho publicado ainda.
      </Card>
    );
  }

  const open = items.find((i) => i.id === openId) ?? null;

  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {items.map((it) => (
          <button
            key={it.id}
            onClick={() => setOpenId(it.id)}
            className="text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg overflow-hidden"
          >
            <Card className="overflow-hidden p-0">
              <div className="grid grid-cols-2 relative">
                <div className="relative">
                  <img
                    src={it.before_url}
                    alt="Antes"
                    loading="lazy"
                    className="w-full h-44 object-cover"
                  />
                  <span className="absolute top-1 left-1 text-[10px] bg-background/85 px-1.5 py-0.5 rounded font-medium">
                    ANTES
                  </span>
                </div>
                <div className="relative">
                  <img
                    src={it.after_url}
                    alt="Depois"
                    loading="lazy"
                    className="w-full h-44 object-cover"
                  />
                  <span className="absolute top-1 right-1 text-[10px] bg-primary text-primary-foreground px-1.5 py-0.5 rounded font-medium">
                    DEPOIS
                  </span>
                </div>
                {it.is_featured && (
                  <Badge className="absolute -translate-x-1/2 left-1/2 top-1 z-10 text-[10px] h-5">
                    <Sparkles className="h-3 w-3 mr-1" /> Destaque
                  </Badge>
                )}
              </div>
              <div className="p-3">
                <div className="text-sm font-medium truncate">
                  {it.title ?? it.service?.name ?? "Trabalho"}
                </div>
                {it.professional?.name && (
                  <div className="text-[11px] text-muted-foreground truncate">
                    por {it.professional.name}
                  </div>
                )}
              </div>
            </Card>
          </button>
        ))}
      </div>

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpenId(null)}>
        <DialogContent className="max-w-3xl p-0 overflow-hidden">
          {open && (
            <div>
              <div className="grid grid-cols-2">
                <div className="relative">
                  <img
                    src={open.before_url}
                    alt="Antes"
                    className="w-full h-72 sm:h-96 object-cover"
                  />
                  <span className="absolute top-2 left-2 text-xs bg-background/85 px-2 py-1 rounded font-medium">
                    ANTES
                  </span>
                </div>
                <div className="relative">
                  <img
                    src={open.after_url}
                    alt="Depois"
                    className="w-full h-72 sm:h-96 object-cover"
                  />
                  <span className="absolute top-2 right-2 text-xs bg-primary text-primary-foreground px-2 py-1 rounded font-medium">
                    DEPOIS
                  </span>
                </div>
              </div>
              <div className="p-4 space-y-1">
                <div className="font-semibold">
                  {open.title ?? open.service?.name ?? "Trabalho"}
                </div>
                {open.professional?.name && (
                  <div className="text-sm text-muted-foreground">
                    Profissional: {open.professional.name}
                  </div>
                )}
                {open.description && (
                  <p className="text-sm text-muted-foreground pt-2">{open.description}</p>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
