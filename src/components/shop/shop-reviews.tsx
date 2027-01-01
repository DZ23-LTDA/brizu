import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { ListaOcultaAoSuporte } from "@/components/admin/lista-oculta-ao-suporte";
import { formatDateLocal, formatDateTimeLocal } from "@/lib/comum/datetime";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";
import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Star, Loader2, MessageCircleReply } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { notifyReviewReply } from "@/lib/clientes/review-notifications.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export type Review = {
  id: string;
  user_id: string | null;
  author_name: string;
  rating: number;
  comment: string | null;
  created_at: string;
  owner_reply: string | null;
  owner_replied_at: string | null;
  customer_reply: string | null;
  customer_replied_at: string | null;
};

type NotifLog = {
  id: string;
  review_id: string;
  channel: "whatsapp" | "email";
  status: "sent" | "skipped" | "failed";
  reason: string | null;
  recipient: string | null;
  created_at: string;
};

function StarRating({
  value,
  onChange,
  size = "md",
}: {
  value: number;
  onChange?: (n: number) => void;
  size?: "sm" | "md" | "lg";
}) {
  const s = size === "sm" ? "h-3.5 w-3.5" : size === "lg" ? "h-5 w-5" : "h-4 w-4";
  return (
    <div className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          disabled={!onChange}
          onClick={() => onChange?.(n)}
          className={onChange ? "cursor-pointer" : "cursor-default"}
          aria-label={`${n} estrelas`}
        >
          <Star
            className={`${s} ${n <= value ? "fill-nivel-ouro text-nivel-ouro-contorno " : "text-muted-foreground/40"}`}
          />
        </button>
      ))}
    </div>
  );
}

/** prazo do aviso ao cliente depois de publicar a resposta */
export const AVISO_PRAZO_MS = 15_000;

export function OwnerReplyEditor({
  review,
  shopId,
  onSaved,
}: {
  review: Review;
  shopId: string;
  onSaved: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(review.owner_reply ?? "");
  const [saving, setSaving] = useState(false);
  const notify = useServerFn(notifyReviewReply);

  // o botão fica travado (e o editor aberto) até o aviso ao cliente terminar:
  // um segundo clique não dispara outro envio
  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      const reply = text.trim();
      const { error } = await supabase
        .from("shop_reviews")
        .update({
          owner_reply: reply || null,
          owner_replied_at: reply ? new Date().toISOString() : null,
        })
        .eq("id", review.id)
        .eq("shop_id", shopId);
      if (error) {
        toast.error(mensagemDeErroParaTela(error));
        return;
      }
      toast.success(reply ? "Resposta publicada" : "Resposta removida");
      if (reply) {
        try {
          // o servidor devolve o status de cada canal ({ whatsapp, email }) ou
          // { skipped } sem resposta; prazo de 15 s para o editor não ficar
          // travado se o envio pendurar (a resposta já está publicada)
          let prazo: ReturnType<typeof setTimeout> | undefined;
          const res = await Promise.race([
            notify({ data: { reviewId: review.id } }),
            new Promise<null>((ok) => {
              prazo = setTimeout(() => ok(null), AVISO_PRAZO_MS);
            }),
          ]).finally(() => clearTimeout(prazo));
          if (res && "whatsapp" in res && res.whatsapp === "sent") {
            toast.success(doRamo("Cliente notificado no WhatsApp"));
          }
        } catch {
          // o aviso ao cliente é best-effort: a resposta já está publicada
        }
      }
      setOpen(false);
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}>
        <MessageCircleReply className="h-3.5 w-3.5 mr-1" />
        {review.owner_reply ? "Editar resposta" : "Responder"}
      </Button>
    );
  }
  return (
    <div className="space-y-2 mt-2">
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        placeholder="Resposta do estabelecimento..."
        disabled={saving}
      />
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
          Cancelar
        </Button>
        <Button size="sm" onClick={save} disabled={saving}>
          {saving && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
          Salvar
        </Button>
      </div>
    </div>
  );
}

function CustomerReplyEditor({
  review,
  shopId,
  userId,
  onSaved,
}: {
  review: Review;
  shopId: string;
  userId: string;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(review.customer_reply ?? "");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const reply = text.trim();
    const { error } = await supabase
      .from("shop_reviews")
      .update({
        customer_reply: reply || null,
        customer_replied_at: reply ? new Date().toISOString() : null,
      })
      .eq("id", review.id)
      .eq("shop_id", shopId)
      .eq("user_id", userId);
    setSaving(false);
    if (error) return toast.error(mensagemDeErroParaTela(error, undefined, { publico: true }));
    toast.success(reply ? "Resposta enviada" : "Resposta removida");
    setOpen(false);
    onSaved();
  }

  if (!open) {
    return (
      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}>
        <MessageCircleReply className="h-3.5 w-3.5 mr-1" />
        {review.customer_reply ? "Editar minha resposta" : "Responder ao estabelecimento"}
      </Button>
    );
  }
  return (
    <div className="space-y-2 mt-2">
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} />
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancelar
        </Button>
        <Button size="sm" onClick={save} disabled={saving}>
          {saving && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
          Enviar
        </Button>
      </div>
    </div>
  );
}

/** Só a equipe vê: as horas são as do relógio do estabelecimento (`fuso`). */
function NotificationsHistory({ reviewId, fuso }: { reviewId: string; fuso: string }) {
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState<NotifLog[] | null>(null);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !logs) {
      const { data } = await supabase
        .from("review_notifications")
        .select("id,review_id,channel,status,reason,recipient,created_at")
        .eq("review_id", reviewId)
        .order("created_at", { ascending: false });
      setLogs((data ?? []) as NotifLog[]);
    }
  }

  return (
    <div className="mt-2">
      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={toggle}>
        {open ? "Ocultar histórico" : "Ver notificações enviadas"}
      </Button>
      {open && emSuporte() && <ListaOcultaAoSuporte />}
      {open && logs && !emSuporte() && (
        <div className="mt-2 text-xs space-y-1">
          {logs.length === 0 ? (
            <p className="text-muted-foreground">Nenhuma notificação registrada.</p>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="flex items-center gap-2 text-muted-foreground">
                <span className="font-mono">{l.channel}</span>
                <span
                  className={
                    l.status === "sent"
                      ? "text-status-sucesso-fg"
                      : l.status === "failed"
                        ? "text-destructive"
                        : ""
                  }
                >
                  {l.status}
                </span>
                {l.reason && <span>· {l.reason}</span>}
                {l.recipient && <span>· {l.recipient}</span>}
                <span className="ml-auto">{formatDateTimeLocal(l.created_at, fuso)}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Quem não entrou vê o caminho, não só a frase: o link leva ao login e volta a esta
 * página, no bloco das avaliações (`volta` é um caminho interno, ex.: `/loja#avaliar`).
 */
export function AvisoParaEntrarEAvaliar({ volta }: { volta?: string }) {
  const destino = volta ? `/login?redirect=${encodeURIComponent(volta)}` : "/login";
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-muted-foreground">
      <span>Entre na sua conta para deixar uma avaliação.</span>
      <Button asChild size="sm" variant="outline">
        <a href={destino}>Entrar para avaliar</a>
      </Button>
    </Card>
  );
}

/** As datas são as de publicação no site: o dia de Brasília, igual para quem lê em qualquer lugar. */
export function ShopReviews({
  shopId,
  onAggregateChange,
  voltaParaAvaliar,
}: {
  shopId: string;
  onAggregateChange?: (data: { average: number; total: number }) => void;
  /** Caminho interno para onde o login devolve quem quer avaliar. */
  voltaParaAvaliar?: string;
}) {
  const doRamo = useTextoDoRamo();
  const { user } = useAuth();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [canReplyAsShop, setCanReplyAsShop] = useState(false);
  const [fusoDaEquipe, setFusoDaEquipe] = useState<string | null>(null);
  const [mine, setMine] = useState<Review | null>(null);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [authorName, setAuthorName] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmandoRemocao, setConfirmandoRemocao] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    const { data, error } = await supabase
      .from("shop_reviews")
      .select(
        "id,user_id,author_name,rating,comment,created_at,owner_reply,owner_replied_at,customer_reply,customer_replied_at",
      )
      .eq("shop_id", shopId)
      .order("created_at", { ascending: false });
    if (error) {
      setReviews([]);
      setMine(null);
      setLoadError(true);
      setLoading(false);
      return;
    }
    const list = (data ?? []) as Review[];
    setReviews(list);
    const own = user ? (list.find((r) => r.user_id === user.id) ?? null) : null;
    setMine(own);
    if (own) {
      setRating(own.rating);
      setComment(own.comment ?? "");
    }
    if (user) {
      const { data: m } = await supabase
        .from("shop_members")
        .select("user_id,role")
        .eq("shop_id", shopId)
        .eq("user_id", user.id)
        .maybeSingle();
      const { data: s } = await supabase
        .from("shops")
        .select("owner_id,timezone")
        .eq("id", shopId)
        .maybeSingle();
      setFusoDaEquipe(s?.timezone ?? null);
      setCanReplyAsShop(
        s?.owner_id === user.id || ["owner", "admin", "manager"].includes(m?.role ?? ""),
      );
    } else {
      setCanReplyAsShop(false);
    }
    setLoading(false);

    if (onAggregateChange) {
      const total = list.length;
      const avg = total > 0 ? list.reduce((a, b) => a + b.rating, 0) / total : 0;
      onAggregateChange({ average: avg, total });
    }
  }, [shopId, user, onAggregateChange]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit() {
    if (!user) return toast.error("Faça login para avaliar");
    const name =
      authorName.trim() ||
      (user.user_metadata?.full_name as string | undefined) ||
      user.email?.split("@")[0] ||
      doRamo("Cliente");

    setSaving(true);
    const { error } = await supabase.from("shop_reviews").upsert(
      {
        shop_id: shopId,
        user_id: user.id,
        author_name: name,
        rating,
        comment: comment.trim() || null,
      },
      { onConflict: "shop_id,user_id" },
    );
    setSaving(false);
    if (error) return toast.error(mensagemDeErroParaTela(error, undefined, { publico: true }));
    toast.success("Avaliação enviada");
    load();
  }

  async function remove() {
    if (!mine) return;
    const { error } = await supabase
      .from("shop_reviews")
      .delete()
      .eq("id", mine.id)
      .eq("shop_id", shopId)
      .eq("user_id", user?.id ?? "");
    // quem chama é o ConfirmarAcao: a falha sobe e aparece dentro do diálogo
    if (error) throw error;
    setMine(null);
    setComment("");
    setRating(5);
    load();
  }

  return (
    <div className="space-y-4">
      {user ? (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-sm">
              {mine ? "Sua avaliação" : "Deixe sua avaliação"}
            </h3>
            <StarRating value={rating} onChange={setRating} size="lg" />
          </div>
          {!mine && (
            <div>
              <Label className="text-xs">Seu nome (opcional)</Label>
              <Input
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                placeholder="Como quer aparecer"
              />
            </div>
          )}
          <Textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Conte como foi sua experiência..."
            rows={3}
          />
          <div className="flex gap-2 justify-end">
            {mine && (
              <Button variant="ghost" size="sm" onClick={() => setConfirmandoRemocao(true)}>
                Remover
              </Button>
            )}
            <Button size="sm" onClick={submit} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {mine ? "Atualizar" : "Enviar avaliação"}
            </Button>
          </div>
        </Card>
      ) : (
        <AvisoParaEntrarEAvaliar volta={voltaParaAvaliar} />
      )}

      {loading ? (
        <Loader2 className="h-5 w-5 animate-spin mx-auto my-6 text-muted-foreground" />
      ) : loadError ? (
        <Card className="p-6 text-center space-y-3" role="alert">
          <p className="text-sm text-muted-foreground">Não foi possível carregar as avaliações.</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Tentar novamente
          </Button>
        </Card>
      ) : reviews.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Ainda não há avaliações.
        </Card>
      ) : (
        reviews.map((r) => (
          <Card key={r.id} className="p-4">
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="font-medium text-sm">{r.author_name}</div>
              <StarRating value={r.rating} size="sm" />
            </div>
            {r.comment && <p className="text-sm text-muted-foreground">{r.comment}</p>}
            <p className="text-xs text-muted-foreground/70 mt-1">
              {formatDateLocal(r.created_at, FUSO_PLATAFORMA)}
            </p>

            {r.owner_reply && (
              <div className="mt-3 border-l-2 border-primary/40 bg-muted/40 rounded-r-md p-3">
                <div className="flex items-center gap-2 text-xs font-medium text-primary mb-1">
                  <MessageCircleReply className="h-3.5 w-3.5" />
                  Resposta do estabelecimento
                  {r.owner_replied_at && (
                    <span className="text-muted-foreground/70 font-normal">
                      • {formatDateLocal(r.owner_replied_at, FUSO_PLATAFORMA)}
                    </span>
                  )}
                </div>
                <p className="text-sm text-foreground/90 whitespace-pre-wrap">{r.owner_reply}</p>
              </div>
            )}

            {r.customer_reply && (
              <div className="mt-3 border-l-2 border-muted-foreground/30 bg-muted/20 rounded-r-md p-3">
                <div className="text-xs font-medium mb-1">
                  {doRamo("Resposta do cliente")}
                  {r.customer_replied_at && (
                    <span className="text-muted-foreground/70 font-normal">
                      {" "}
                      • {formatDateLocal(r.customer_replied_at, FUSO_PLATAFORMA)}
                    </span>
                  )}
                </div>
                <p className="text-sm text-foreground/90 whitespace-pre-wrap">{r.customer_reply}</p>
              </div>
            )}

            <div className="flex flex-wrap gap-1 mt-1">
              {canReplyAsShop && <OwnerReplyEditor review={r} shopId={shopId} onSaved={load} />}
              {user?.id === r.user_id && r.owner_reply && (
                <CustomerReplyEditor review={r} shopId={shopId} userId={user.id} onSaved={load} />
              )}
            </div>
            {canReplyAsShop && fusoDaEquipe && (
              <NotificationsHistory reviewId={r.id} fuso={fusoDaEquipe} />
            )}
          </Card>
        ))
      )}
      <ConfirmarAcao
        aberto={confirmandoRemocao}
        onFechar={() => setConfirmandoRemocao(false)}
        titulo="Remover sua avaliação?"
        descricao="Sua avaliação e a nota que você deu a este estabelecimento deixam de aparecer. Você pode escrever outra depois."
        rotuloConfirmar="Remover avaliação"
        onConfirmar={remove}
        mensagemDoErro={(e) => mensagemDeErroParaTela(e, undefined, { publico: true })}
      />
    </div>
  );
}
