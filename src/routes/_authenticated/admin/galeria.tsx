import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Loader2,
  Plus,
  Trash2,
  Image as ImageIcon,
  MapPin,
  Upload,
  GripVertical,
} from "lucide-react";
import { toast } from "sonner";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AddressAutocomplete } from "@/components/shop/address-autocomplete";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";
import { resolveMany } from "@/lib/shop-photo-url";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// Geocode an address using the same provider as AddressAutocomplete (Nominatim).
async function geocodeAddress(query: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "1");
    url.searchParams.set("countrycodes", "br");
    url.searchParams.set("q", query);
    const res = await fetch(url.toString(), { headers: { Accept: "application/json" } });
    const data = (await res.json()) as Array<{ lat: string; lon: string }>;
    if (!data?.length) return null;
    return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
  } catch {
    return null;
  }
}

// Haversine distance in kilometers.
function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export const Route = createFileRoute("/_authenticated/admin/galeria")({
  component: GaleriaPage,
});

type Photo = {
  id: string;
  url: string | null;
  storage_path: string | null;
  caption: string | null;
  sort_order: number;
  resolvedUrl: string;
};

function GaleriaPage() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [loading, setLoading] = useState(true);
  const [externalUrl, setExternalUrl] = useState("");
  const [caption, setCaption] = useState("");
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  async function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIdx = photos.findIndex((p) => p.id === active.id);
    const newIdx = photos.findIndex((p) => p.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const next = arrayMove(photos, oldIdx, newIdx).map((p, i) => ({ ...p, sort_order: i }));
    setPhotos(next);
    const updates = next.map((p) =>
      supabase.from("shop_photos").update({ sort_order: p.sort_order }).eq("id", p.id),
    );
    const results = await Promise.all(updates);
    const failed = results.find((r) => r.error);
    if (failed?.error) toast.error(failed.error.message);
  }

  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [savingGeo, setSavingGeo] = useState(false);
  const [shopAddress, setShopAddress] = useState<{
    address: string | null;
    city: string | null;
    state: string | null;
  }>({ address: null, city: null, state: null });
  const [confirmGps, setConfirmGps] = useState<{
    lat: number;
    lng: number;
    distanceKm: number;
  } | null>(null);
  const [checkingGps, setCheckingGps] = useState(false);

  const load = useCallback(async () => {
    if (!shop) return;
    setLoading(true);
    const { data } = await supabase
      .from("shop_photos")
      .select("id,url,storage_path,caption,sort_order")
      .eq("shop_id", shop.id)
      .order("sort_order")
      .order("created_at");
    const resolved = await resolveMany((data ?? []) as Omit<Photo, "resolvedUrl">[]);
    setPhotos(resolved as Photo[]);

    const { data: s } = await supabase
      .from("shops")
      .select("latitude,longitude,address,city,state")
      .eq("id", shop.id)
      .single();
    if (s) {
      setLat(s.latitude != null ? String(s.latitude) : "");
      setLng(s.longitude != null ? String(s.longitude) : "");
      setShopAddress({ address: s.address, city: s.city, state: s.state });
    }
    setLoading(false);
  }, [shop]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addExternal() {
    if (!shop || !externalUrl.trim()) return;
    setAdding(true);
    const { error } = await supabase.from("shop_photos").insert({
      shop_id: shop.id,
      url: externalUrl.trim(),
      caption: caption.trim() || null,
      sort_order: photos.length,
    });
    setAdding(false);
    if (error) return toast.error(error.message);
    setExternalUrl("");
    setCaption("");
    toast.success("Foto adicionada");
    load();
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !shop) return;
    setUploading(true);
    try {
      const prepared = await prepareBrowserImage(file, {
        allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/avif"],
        maxInputBytes: 10 * 1024 * 1024,
        maxBytes: MEDIA_BUCKET_UPLOAD_LIMIT_BYTES["shop-assets"],
        targetBytes: 200 * 1024,
        compressToWebp: true,
      });
      const ext = prepared.file.name.split(".").pop()?.toLowerCase() || "webp";
      const path = `gallery/${shop.id}/${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("shop-assets")
        .upload(path, prepared.file, { cacheControl: "3600", upsert: false });
      if (upErr) throw upErr;
      const { error: insErr } = await supabase.from("shop_photos").insert({
        shop_id: shop.id,
        storage_path: path,
        caption: caption.trim() || null,
        sort_order: photos.length,
      } as never);
      if (insErr) throw insErr;
      setCaption("");
      toast.success(prepared.compressed ? "Foto otimizada e enviada" : "Foto enviada");
      load();
    } catch (err) {
      toast.error(
        err instanceof Error && err.name !== "ImageValidationError"
          ? err.message
          : "Envie uma imagem JPEG, PNG, WebP ou AVIF válida, que possa ser otimizada para até 200 KB.",
      );
    } finally {
      setUploading(false);
    }
  }

  async function remove(p: Photo) {
    if (!confirm("Remover esta foto?")) return;
    if (p.storage_path) {
      await supabase.storage.from("shop-assets").remove([p.storage_path]);
    }
    const { error } = await supabase.from("shop_photos").delete().eq("id", p.id);
    if (error) return toast.error(error.message);
    load();
  }

  async function saveGeo() {
    if (!shop) return;
    setSavingGeo(true);
    const latitude = lat.trim() ? parseFloat(lat.replace(",", ".")) : null;
    const longitude = lng.trim() ? parseFloat(lng.replace(",", ".")) : null;
    if ((lat && Number.isNaN(latitude)) || (lng && Number.isNaN(longitude))) {
      setSavingGeo(false);
      return toast.error("Coordenadas inválidas");
    }
    const { error } = await supabase
      .from("shops")
      .update({ latitude, longitude })
      .eq("id", shop.id);
    setSavingGeo(false);
    if (error) return toast.error(error.message);
    toast.success("Localização atualizada");
  }

  function applyGpsCoords(latVal: number, lngVal: number) {
    setLat(latVal.toFixed(6));
    setLng(lngVal.toFixed(6));
    toast.success("Coordenadas preenchidas");
  }

  function useCurrentLocation() {
    if (!navigator.geolocation) return toast.error("Geolocalização indisponível");
    setCheckingGps(true);
    navigator.geolocation.getCurrentPosition(
      async (p) => {
        const gps = { lat: p.coords.latitude, lng: p.coords.longitude };
        const parts = [shopAddress.address, shopAddress.city, shopAddress.state]
          .map((s) => (s ?? "").trim())
          .filter(Boolean);
        // Sem endereço cadastrado: comportamento original (salva direto).
        if (parts.length === 0) {
          applyGpsCoords(gps.lat, gps.lng);
          setCheckingGps(false);
          return;
        }
        const geocoded = await geocodeAddress(parts.join(", "));
        setCheckingGps(false);
        if (!geocoded) {
          // Falhou ao geocodificar — sem comparação possível, segue fluxo original.
          applyGpsCoords(gps.lat, gps.lng);
          return;
        }
        const dKm = distanceKm(gps, geocoded);
        if (dKm > 2) {
          setConfirmGps({ lat: gps.lat, lng: gps.lng, distanceKm: dKm });
          return;
        }
        applyGpsCoords(gps.lat, gps.lng);
      },
      (e) => {
        setCheckingGps(false);
        toast.error(e.message);
      },
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold">Galeria e localização</h1>
        <p className="text-sm text-muted-foreground">
          Fotos da barbearia para a página pública e coordenadas usadas no cálculo de distância.
        </p>
      </div>

      <Card className="p-5 space-y-4">
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">Endereço e coordenadas</h2>
        </div>

        <AddressAutocomplete
          label="Buscar endereço (preenche lat/lng automaticamente)"
          onPick={(g) => {
            setLat(g.lat.toFixed(6));
            setLng(g.lng.toFixed(6));
            toast.success("Endereço selecionado — clique em Salvar");
          }}
        />

        <div className="grid sm:grid-cols-3 gap-3 items-end">
          <div>
            <Label>Latitude</Label>
            <Input value={lat} onChange={(e) => setLat(e.target.value)} placeholder="-15.7942" />
          </div>
          <div>
            <Label>Longitude</Label>
            <Input value={lng} onChange={(e) => setLng(e.target.value)} placeholder="-47.8825" />
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={useCurrentLocation} disabled={checkingGps}>
              {checkingGps ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : (
                <MapPin className="h-4 w-4 mr-1" />
              )}
              Usar a minha
            </Button>
            <Button onClick={saveGeo} disabled={savingGeo}>
              {savingGeo && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Salvar
            </Button>
          </div>
        </div>
      </Card>

      <Card className="p-5 space-y-4">
        <div className="flex items-center gap-2">
          <ImageIcon className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">Adicionar foto</h2>
        </div>

        <Tabs defaultValue="upload">
          <TabsList>
            <TabsTrigger value="upload">Upload</TabsTrigger>
            <TabsTrigger value="url">URL externa</TabsTrigger>
          </TabsList>

          <TabsContent value="upload" className="space-y-3 pt-3">
            <div>
              <Label>Legenda (opcional)</Label>
              <Input value={caption} onChange={(e) => setCaption(e.target.value)} />
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif"
              className="hidden"
              onChange={handleUpload}
            />
            <Button onClick={() => fileRef.current?.click()} disabled={uploading}>
              {uploading ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Upload className="h-4 w-4 mr-2" />
              )}
              Escolher imagem (até 5MB)
            </Button>
          </TabsContent>

          <TabsContent value="url" className="space-y-3 pt-3">
            <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-3 items-end">
              <div>
                <Label>URL da imagem</Label>
                <Input
                  value={externalUrl}
                  onChange={(e) => setExternalUrl(e.target.value)}
                  placeholder="https://..."
                />
              </div>
              <div>
                <Label>Legenda (opcional)</Label>
                <Input value={caption} onChange={(e) => setCaption(e.target.value)} />
              </div>
              <Button onClick={addExternal} disabled={adding || !externalUrl.trim()}>
                {adding ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4 mr-1" />
                )}
                Adicionar
              </Button>
            </div>
          </TabsContent>
        </Tabs>
      </Card>

      {loading ? (
        <Loader2 className="h-6 w-6 animate-spin mx-auto my-12 text-muted-foreground" />
      ) : photos.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhuma foto cadastrada ainda.
        </Card>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Arraste pelo punho <GripVertical className="inline h-3 w-3" /> para reordenar.
          </p>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={photos.map((p) => p.id)} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                {photos.map((p) => (
                  <SortablePhoto key={p.id} photo={p} onRemove={() => remove(p)} />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </>
      )}

      <AlertDialog open={confirmGps !== null} onOpenChange={(open) => !open && setConfirmGps(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Você está longe do endereço cadastrado</AlertDialogTitle>
            <AlertDialogDescription>
              Essa localização está a {confirmGps?.distanceKm.toFixed(1)} km do endereço cadastrado
              da barbearia. Confirme que você está fisicamente na barbearia antes de salvar, ou
              cadastre o endereço corretamente pelo campo de busca acima.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setConfirmGps(null)}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmGps) applyGpsCoords(confirmGps.lat, confirmGps.lng);
                setConfirmGps(null);
              }}
            >
              Usar mesmo assim
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SortablePhoto({ photo, onRemove }: { photo: Photo; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: photo.id,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };
  return (
    <Card ref={setNodeRef} style={style} className="overflow-hidden group relative">
      <img
        src={photo.resolvedUrl}
        alt={photo.caption ?? ""}
        className="w-full aspect-square object-cover"
        loading="lazy"
      />
      {photo.caption && (
        <div className="p-2 text-xs text-muted-foreground truncate">{photo.caption}</div>
      )}
      <button
        {...attributes}
        {...listeners}
        type="button"
        aria-label="Reordenar"
        className="absolute top-2 left-2 h-7 w-7 rounded-md bg-background/80 backdrop-blur flex items-center justify-center cursor-grab active:cursor-grabbing opacity-0 group-hover:opacity-100 transition"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>
      <Button
        size="icon"
        variant="destructive"
        onClick={onRemove}
        className="absolute top-2 right-2 h-7 w-7 opacity-0 group-hover:opacity-100 transition"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </Card>
  );
}
