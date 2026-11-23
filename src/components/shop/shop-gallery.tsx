import { useEffect, useMemo, useState } from "react";
import { Loader2, X, ChevronLeft, ChevronRight, Play } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { resolveMany } from "@/lib/shop-photo-url";

export type ShopPhoto = {
  id: string;
  url: string | null;
  storage_path: string | null;
  caption: string | null;
  category: string;
  media_type: string;
  is_featured: boolean;
  resolvedUrl: string;
};

const CATEGORIES: Array<{ key: string; label: string }> = [
  { key: "all", label: "Tudo" },
  { key: "ambiente", label: "Ambiente" },
  { key: "equipe", label: "Equipe" },
  { key: "trabalhos", label: "Trabalhos" },
  { key: "produtos", label: "Produtos" },
  { key: "eventos", label: "Eventos" },
  { key: "videos", label: "Vídeos" },
];

export function ShopGallery({ shopId }: { shopId: string }) {
  const [photos, setPhotos] = useState<ShopPhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [tab, setTab] = useState<string>("all");

  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from("shop_photos")
        .select("id,url,storage_path,caption,category,media_type,is_featured")
        .eq("shop_id", shopId)
        .order("is_featured", { ascending: false })
        .order("sort_order")
        .order("created_at");
      const resolved = await resolveMany((data ?? []) as Omit<ShopPhoto, "resolvedUrl">[]);
      setPhotos(resolved as ShopPhoto[]);
      setLoading(false);
    })();
  }, [shopId]);

  const availableCats = useMemo(() => {
    const s = new Set(photos.map((p) => p.category));
    return CATEGORIES.filter((c) => c.key === "all" || s.has(c.key));
  }, [photos]);

  const filtered = useMemo(
    () => (tab === "all" ? photos : photos.filter((p) => p.category === tab)),
    [photos, tab],
  );

  if (loading) {
    return <Loader2 className="h-5 w-5 animate-spin mx-auto my-6 text-muted-foreground" />;
  }
  if (photos.length === 0) {
    return (
      <Card className="p-6 text-center text-sm text-muted-foreground">Sem fotos cadastradas.</Card>
    );
  }

  const cur = openIdx != null ? filtered[openIdx] : null;

  return (
    <>
      {availableCats.length > 2 && (
        <div className="flex gap-2 overflow-x-auto pb-2 mb-2">
          {availableCats.map((c) => (
            <button
              key={c.key}
              onClick={() => {
                setTab(c.key);
                setOpenIdx(null);
              }}
              className={[
                "shrink-0 px-3 py-1 rounded-full text-xs font-medium border transition",
                tab === c.key
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-card border-border hover:border-primary/50 text-muted-foreground",
              ].join(" ")}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      <div className="text-xs text-muted-foreground mb-2">
        {filtered.length} {filtered.length === 1 ? "foto" : "fotos"}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
        {filtered.map((p, i) => (
          <button
            key={p.id}
            onClick={() => setOpenIdx(i)}
            className="relative aspect-square overflow-hidden rounded-md bg-muted hover:opacity-90 transition group"
          >
            {p.media_type === "video" ? (
              <>
                <video
                  src={p.resolvedUrl}
                  className="h-full w-full object-cover"
                  muted
                  preload="metadata"
                />
                <span className="absolute inset-0 grid place-items-center bg-black/30">
                  <Play className="h-8 w-8 text-white" />
                </span>
              </>
            ) : (
              <img
                src={p.resolvedUrl}
                alt={p.caption ?? ""}
                className="h-full w-full object-cover"
                loading="lazy"
              />
            )}
          </button>
        ))}
      </div>

      <Dialog open={openIdx != null} onOpenChange={(v) => !v && setOpenIdx(null)}>
        <DialogContent className="max-w-3xl p-0 overflow-hidden bg-background">
          {cur && (
            <div className="relative">
              {cur.media_type === "video" ? (
                <video
                  src={cur.resolvedUrl}
                  controls
                  autoPlay
                  className="w-full max-h-[80vh] bg-black"
                />
              ) : (
                <img
                  src={cur.resolvedUrl}
                  alt={cur.caption ?? ""}
                  className="w-full max-h-[80vh] object-contain bg-black"
                />
              )}
              <button
                onClick={() => setOpenIdx(null)}
                className="absolute top-2 right-2 h-8 w-8 grid place-items-center bg-background/80 rounded-full"
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
              </button>
              {filtered.length > 1 && (
                <>
                  <button
                    onClick={() => setOpenIdx((i) => (i! > 0 ? i! - 1 : filtered.length - 1))}
                    className="absolute left-2 top-1/2 -translate-y-1/2 h-9 w-9 grid place-items-center bg-background/80 rounded-full"
                    aria-label="Anterior"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    onClick={() => setOpenIdx((i) => (i! < filtered.length - 1 ? i! + 1 : 0))}
                    className="absolute right-2 top-1/2 -translate-y-1/2 h-9 w-9 grid place-items-center bg-background/80 rounded-full"
                    aria-label="Próxima"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                </>
              )}
              {cur.caption && (
                <div className="p-3 text-sm text-muted-foreground bg-card border-t border-border">
                  {cur.caption}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
