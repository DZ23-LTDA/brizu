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
import { logger } from "@/lib/infra/logger";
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
import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AddressAutocomplete } from "@/components/shop/address-autocomplete";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";
import { resolveMany } from "@/lib/loja/shop-photo-url";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { gravacaoRecusada } from "@/lib/loja/gravacao-recusada";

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

const SEM_FOTOS: Photo[] = [];
const SO_A_DONA_MUDA_A_LOCALIZACAO =
  "A localização é com a dona ou a sócia do estabelecimento. Peça a uma delas para mudar.";

function GaleriaPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const { contexts } = useUserContexts();
  // a localização é da dona e da sócia (política "Shops: owner update"); a gerente vê. Papel ainda não lido:
  // fica como para a dona, e o banco é quem decide.
  const papel = contexts.find((c) => c.kind === "admin" && c.shopId === shop?.id)?.role;
  const soVeALocalizacao = Boolean(papel) && papel !== "owner" && papel !== "admin";
  // fotos presas à loja que as carregou (troca de loja não mostra nem mexe nas da anterior)
  const {
    dados: photos,
    carregado: fotosCarregadas,
    iniciar,
    emVigor,
    ajustar: setPhotosDaLoja,
  } = useDadosDaLoja<Photo[]>(shop?.id ?? null, SEM_FOTOS);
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
    if (!shop || !fotosCarregadas || oldIdx < 0 || newIdx < 0) return;
    const next = arrayMove(photos, oldIdx, newIdx).map((p, i) => ({ ...p, sort_order: i }));
    setPhotosDaLoja(() => next);
    const updates = next.map((p) =>
      supabase
        .from("shop_photos")
        .update({ sort_order: p.sort_order })
        .eq("id", p.id)
        .eq("shop_id", shop.id)
        .select("id"),
    );
    const results = await Promise.all(updates);
    const failed = results.find((r) => r.error || !r.data?.length);
    if (failed) {
      const motivo = await gravacaoRecusada(shop.id, failed.error ?? undefined);
      toast.error(motivo.message);
      // a ordem mostrada não é a gravada: volta à do banco
      void load();
    }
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
  const [fotoParaRemover, setFotoParaRemover] = useState<Photo | null>(null);

  // loja dona dos campos de coordenada: troca de loja zera o formulário na hora,
  // para não salvar na B as coordenadas que vieram da A
  const [lojaDoFormulario, setLojaDoFormulario] = useState<string | null>(null);
  // loja cujas coordenadas já chegaram do banco: antes disso salvar gravaria
  // campos vazios por cima das coordenadas reais
  const [coordenadasDaLoja, setCoordenadasDaLoja] = useState<string | null>(null);
  const coordenadasProntas = !!shop && coordenadasDaLoja === shop.id;
  if ((shop?.id ?? null) !== lojaDoFormulario) {
    setLojaDoFormulario(shop?.id ?? null);
    setLat("");
    setLng("");
    setShopAddress({ address: null, city: null, state: null });
    setConfirmGps(null);
    setCheckingGps(false);
    setCoordenadasDaLoja(null);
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
    const { data, error: erroFotos } = await supabase
      .from("shop_photos")
      .select("id,url,storage_path,caption,sort_order")
      .eq("shop_id", shop.id)
      .order("sort_order")
      .order("created_at");
    if (!carga.vale()) return;
    if (erroFotos) {
      // falha de leitura NÃO é galeria vazia: avisa e deixa as gravações de foto
      // bloqueadas (fotosCarregadas falso) até uma leitura dar certo
      toast.error("Não foi possível carregar as fotos deste estabelecimento. Recarregue a página.");
    } else {
      const resolved = await resolveMany((data ?? []) as Omit<Photo, "resolvedUrl">[]);
      if (!carga.vale()) return;
      carga.gravar(resolved as Photo[]);
    }

    const { data: s, error: erroCoordenadas } = await supabase
      .from("shops")
      .select("latitude,longitude,address,city,state")
      .eq("id", shop.id)
      .single();
    if (!carga.vale()) return;
    if (erroCoordenadas) {
      // sem as coordenadas reais o salvar fica bloqueado; diz por quê
      toast.error(
        "Não foi possível carregar a localização deste estabelecimento. Recarregue a página.",
      );
    }
    if (s) {
      setLat(s.latitude != null ? String(s.latitude) : "");
      setLng(s.longitude != null ? String(s.longitude) : "");
      setShopAddress({ address: s.address, city: s.city, state: s.state });
      setCoordenadasDaLoja(shop.id);
    }
    setLoading(false);
  }, [shop, iniciar, emVigor]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addExternal() {
    if (!shop || !fotosCarregadas || !externalUrl.trim()) return;
    setAdding(true);
    const { error } = await supabase.from("shop_photos").insert({
      shop_id: shop.id,
      url: externalUrl.trim(),
      caption: caption.trim() || null,
      sort_order: photos.length,
    });
    setAdding(false);
    if (error) return toast.error(mensagemDeErroParaTela(error));
    setExternalUrl("");
    setCaption("");
    toast.success("Foto adicionada");
    load();
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !shop || !fotosCarregadas) return;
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
      });
      if (insErr) throw insErr;
      setCaption("");
      toast.success(prepared.compressed ? "Foto otimizada e enviada" : "Foto enviada");
      load();
    } catch (err) {
      toast.error(
        err instanceof Error && err.name !== "ImageValidationError"
          ? mensagemDeErroParaTela(err, "Não conseguimos enviar a foto. Tente de novo.")
          : "Envie uma imagem JPEG, PNG, WebP ou AVIF válida, que possa ser otimizada para até 200 KB.",
      );
    } finally {
      setUploading(false);
    }
  }

  // quem chama é o ConfirmarAcao: a falha sobe e aparece dentro do diálogo
  async function remove(p: Photo) {
    if (!shop || !fotosCarregadas) {
      throw new ErroComMensagemPronta("A lista mudou de estabelecimento. Confira e tente de novo.");
    }
    // apaga a linha só se ela for da loja em vigor (o id pode ser de uma lista
    // antiga); o arquivo só sai depois, e só se a linha era mesmo desta loja
    const { data: apagadas, error } = await supabase
      .from("shop_photos")
      .delete()
      .eq("id", p.id)
      .eq("shop_id", shop.id)
      .select("id");
    if (error) throw error;
    if (!apagadas?.length)
      throw new ErroComMensagemPronta("A lista mudou de estabelecimento. Confira e tente de novo.");
    if (p.storage_path) {
      const { error: erroArquivo } = await supabase.storage
        .from("shop-assets")
        .remove([p.storage_path]);
      if (erroArquivo) {
        // a foto já saiu da galeria; só o arquivo ficou no armazenamento
        logger.warn("[galeria] foto removida, mas o arquivo ficou no armazenamento", {
          caminho: p.storage_path,
          erro: erroArquivo.message,
        });
        toast.warning("Foto removida da galeria. O arquivo não pôde ser apagado agora.");
      }
    }
    load();
  }

  async function saveGeo() {
    if (!shop || !coordenadasProntas || !emVigor(shop.id)) return;
    setSavingGeo(true);
    const latitude = lat.trim() ? parseFloat(lat.replace(",", ".")) : null;
    const longitude = lng.trim() ? parseFloat(lng.replace(",", ".")) : null;
    if ((lat && Number.isNaN(latitude)) || (lng && Number.isNaN(longitude))) {
      setSavingGeo(false);
      return toast.error("Coordenadas inválidas");
    }
    const { data: gravada, error } = await supabase
      .from("shops")
      .update({ latitude, longitude })
      .eq("id", shop.id)
      .select("id");
    setSavingGeo(false);
    if (error) return toast.error(mensagemDeErroParaTela(error));
    // a RLS barra sem erro quem não é a dona nem a sócia: zero linhas não é "atualizada"
    if (!gravada?.length) return toast.error(SO_A_DONA_MUDA_A_LOCALIZACAO);
    toast.success("Localização atualizada");
  }

  function applyGpsCoords(latVal: number, lngVal: number) {
    setLat(latVal.toFixed(6));
    setLng(lngVal.toFixed(6));
    toast.success("Coordenadas preenchidas");
  }

  function useCurrentLocation() {
    if (!navigator.geolocation) return toast.error("Geolocalização indisponível");
    if (!shop || !coordenadasProntas) return;
    // a resposta do GPS e da geocodificação chega depois: só vale na loja em que
    // a pessoa pediu (senão as coordenadas da A iriam para o formulário da B)
    const loja = shop.id;
    setCheckingGps(true);
    navigator.geolocation.getCurrentPosition(
      async (p) => {
        if (!emVigor(loja)) return;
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
        if (!emVigor(loja)) return;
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
        if (!emVigor(loja)) return;
        setCheckingGps(false);
        toast.error(
          mensagemDeErroParaTela(
            e,
            "Não foi possível pegar sua localização. Permita o acesso no navegador e tente de novo.",
          ),
        );
      },
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold">Galeria e localização</h1>
        <p className="text-sm text-muted-foreground">
          Fotos da empresa para a página pública e coordenadas usadas no cálculo de distância.
        </p>
      </div>

      <Card className="p-5 space-y-4">
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">Endereço e coordenadas</h2>
        </div>

        {/* key pela loja: na troca, o componente remonta e some com a lista e as
            buscas em andamento da loja anterior (nada da A é escolhido na B) */}
        {/* desabilitado até as coordenadas desta loja chegarem */}
        {soVeALocalizacao ? (
          <p className="text-sm text-muted-foreground">{SO_A_DONA_MUDA_A_LOCALIZACAO}</p>
        ) : (
          <fieldset disabled={!coordenadasProntas} className="contents">
            <AddressAutocomplete
              key={shop?.id ?? "sem-loja"}
              label="Buscar endereço (preenche lat/lng automaticamente)"
              onPick={(g) => {
                // emVigor lê a loja de AGORA (esta função pode ser de um render antigo)
                if (!shop || !emVigor(shop.id) || !coordenadasProntas) return;
                setLat(g.lat.toFixed(6));
                setLng(g.lng.toFixed(6));
                toast.success("Endereço selecionado. Clique em Salvar");
              }}
            />
          </fieldset>
        )}

        <div className="grid sm:grid-cols-3 gap-3 items-end">
          <div>
            <Label htmlFor="galeria-latitude">Latitude</Label>
            <Input
              id="galeria-latitude"
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              readOnly={soVeALocalizacao}
              placeholder="-15.7942"
            />
          </div>
          <div>
            <Label htmlFor="galeria-longitude">Longitude</Label>
            <Input
              id="galeria-longitude"
              value={lng}
              onChange={(e) => setLng(e.target.value)}
              readOnly={soVeALocalizacao}
              placeholder="-47.8825"
            />
          </div>
          {!soVeALocalizacao && (
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={useCurrentLocation}
                disabled={checkingGps || !coordenadasProntas}
              >
                {checkingGps ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <MapPin className="h-4 w-4 mr-1" />
                )}
                Usar a minha
              </Button>
              <Button onClick={saveGeo} disabled={savingGeo || !coordenadasProntas}>
                {savingGeo && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Salvar
              </Button>
            </div>
          )}
        </div>
      </Card>

      <Card className="p-5 space-y-4">
        <div className="flex items-center gap-2">
          <ImageIcon className="h-4 w-4 text-primary" />
          <h2 className="font-semibold">Adicionar foto</h2>
        </div>

        <Tabs defaultValue="upload">
          <TabsList>
            <TabsTrigger value="upload">Enviar arquivo</TabsTrigger>
            <TabsTrigger value="url">Link externo</TabsTrigger>
          </TabsList>

          <TabsContent value="upload" className="space-y-3 pt-3">
            <div>
              <Label htmlFor="galeria-legenda-arquivo">Legenda (opcional)</Label>
              <Input
                id="galeria-legenda-arquivo"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
              />
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif"
              className="hidden"
              onChange={handleUpload}
            />
            <Button
              onClick={() => fileRef.current?.click()}
              disabled={uploading || !fotosCarregadas}
            >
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
                <Label htmlFor="galeria-url">URL da imagem</Label>
                <Input
                  id="galeria-url"
                  value={externalUrl}
                  onChange={(e) => setExternalUrl(e.target.value)}
                  placeholder="https://..."
                />
              </div>
              <div>
                <Label htmlFor="galeria-legenda-url">Legenda (opcional)</Label>
                <Input
                  id="galeria-legenda-url"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                />
              </div>
              <Button
                onClick={addExternal}
                disabled={adding || !fotosCarregadas || !externalUrl.trim()}
              >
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
                  <SortablePhoto key={p.id} photo={p} onRemove={() => setFotoParaRemover(p)} />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </>
      )}

      <ConfirmarAcao
        aberto={confirmGps !== null}
        onFechar={() => setConfirmGps(null)}
        titulo="Você está longe do endereço cadastrado"
        descricao={`Essa localização está a ${confirmGps ? confirmGps.distanceKm.toFixed(1) : "?"} km do endereço cadastrado da empresa. Confirme que você está fisicamente no local antes de salvar, ou cadastre o endereço corretamente pelo campo de busca acima.`}
        rotuloConfirmar="Usar mesmo assim"
        destrutiva={false}
        onConfirmar={() => {
          if (confirmGps) applyGpsCoords(confirmGps.lat, confirmGps.lng);
        }}
      />
      <ConfirmarAcao
        aberto={fotoParaRemover !== null}
        onFechar={() => setFotoParaRemover(null)}
        titulo="Remover esta foto?"
        descricao={
          fotoParaRemover?.caption
            ? `A foto “${fotoParaRemover.caption}” sai da galeria pública do estabelecimento.`
            : "A foto sai da galeria pública do estabelecimento."
        }
        rotuloConfirmar="Remover foto"
        onConfirmar={() => (fotoParaRemover ? remove(fotoParaRemover) : undefined)}
      />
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
        aria-label={photo.caption ? `Remover a foto ${photo.caption}` : "Remover a foto"}
        className="absolute top-2 right-2 h-7 w-7 opacity-0 group-hover:opacity-100 transition"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </Card>
  );
}
