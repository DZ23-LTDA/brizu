import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useUserContexts } from "@/hooks/use-contexts";
import {
  Plus,
  Trash2,
  FileText,
  Loader2,
  Pencil,
  X,
  Sparkles,
  Eye,
  EyeOff,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import {
  BLOG_ORIGIN_LABEL,
  BLOG_STATUS_LABEL,
  BLOG_VERTICAL_LABEL,
  getBlogGenerationStatus,
  runBlogGeneration,
  normalizeBlogBrand,
  normalizeBlogOrigin,
  normalizeBlogStatus,
  normalizeBlogVertical,
  type BlogPostStatus,
} from "@/lib/contracts/blog.contract";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { CampoDeFoto, type FotoEscolhida } from "@/components/admin/campo-de-foto";
import { enviarImagemDoBlog } from "@/lib/conteudo/imagem-do-blog.functions";
import { mudarPublicacaoDoPost, salvarPostDoBlog } from "@/lib/conteudo/blog-post.functions";
import {
  minutosDeLeitura,
  motivoDaFalha,
  avisoDoQueFalta,
  oQueFaltaParaPublicar,
} from "@/lib/conteudo/texto-do-post";
import { FOTO_NAO_ACEITA, prepararFotoDaLoja } from "@/lib/loja/preparar-foto-da-loja";
import {
  AVISO_DO_AGENDAMENTO,
  diaEmBrasilia,
  primeiroDiaPossivel,
} from "@/lib/conteudo/agendamento-do-post";
import { imagemDaCasa } from "@/lib/media/imagem-da-casa";

async function prepararImagem(arquivo: File): Promise<string> {
  try {
    return (await prepararFotoDaLoja(arquivo)).fotoBase64;
  } catch {
    throw new Error(FOTO_NAO_ACEITA);
  }
}

export const Route = createFileRoute("/_authenticated/admin/blog")({
  head: () => ({ meta: [{ title: "Blog — Admin Brizu" }] }),
  component: BlogAdminPage,
});

type Category = { id: string; name: string; slug: string };
type Post = {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  content_md: string;
  cover_url: string | null;
  category_id: string | null;
  author_name: string | null;
  status: string;
  /** Campos opcionais fornecidos pelo backend multivertical (Quest). */
  content_origin?: string | null;
  brand?: string | null;
  vertical?: string | null;
  scheduled_for?: string | null;
  published_at: string | null;
  seo_title: string | null;
  seo_description: string | null;
  og_image_url: string | null;
  reading_minutes: number | null;
  views_count: number;
  updated_at: string;
  failure_reason?: string | null;
};

function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 80);
}

function BlogAdminPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  // O painel "Automação diária" consome /api/admin/blog/generation/status, que
  // exige platform admin (assertPlatformAdmin). Para donos de loja o endpoint
  // devolvia 403 e sujava o console — o painel é responsabilidade da plataforma.
  const { contexts } = useUserContexts();
  const isPlatformAdmin = contexts.some((c) => c.kind === "platform");
  const [editing, setEditing] = useState<Post | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [tab, setTab] = useState<BlogPostStatus>("published");

  const postsQ = useQuery({
    queryKey: ["admin-blog-posts"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("blog_posts")
        .select("*")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data as Post[];
    },
  });

  const catsQ = useQuery({
    queryKey: ["admin-blog-categories"],
    queryFn: async () => {
      const { data, error } = await supabase.from("blog_categories").select("*").order("name");
      if (error) throw error;
      return data as Category[];
    },
  });

  const deleteMut = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("blog_posts").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Post removido");
      qc.invalidateQueries({ queryKey: ["admin-blog-posts"] });
    },
    // sem toast de erro aqui: a confirmação (ConfirmarAcao) mostra a falha dentro do diálogo
  });

  const publishMut = useMutation({
    mutationFn: async ({ id, publish }: { id: string; publish: boolean }) => {
      const { falhas } = await mudarPublicacaoDoPost({ data: { id, publicar: publish } });
      if (falhas.length > 0) throw new Error(oQueFaltaParaPublicar(falhas));
    },
    onSuccess: (_d, v) => {
      toast.success(v.publish ? "Post publicado" : "Post despublicado");
      qc.invalidateQueries({ queryKey: ["admin-blog-posts"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const allPosts = useMemo(() => postsQ.data ?? [], [postsQ.data]);

  const counts = useMemo(() => {
    const base: Record<BlogPostStatus, number> = {
      published: 0,
      draft: 0,
      scheduled: 0,
      failed: 0,
      archived: 0,
    };
    for (const p of allPosts) base[normalizeBlogStatus(p.status)] += 1;
    return base;
  }, [allPosts]);

  const visiblePosts = useMemo(
    () => allPosts.filter((p) => normalizeBlogStatus(p.status) === tab),
    [allPosts, tab],
  );

  const categoryNames = useMemo(
    () => new Map((catsQ.data ?? []).map((c) => [c.id, c.name])),
    [catsQ.data],
  );

  function openNew() {
    setEditing(null);
    setShowForm(true);
  }
  function openEdit(p: Post) {
    setEditing(p);
    setShowForm(true);
  }

  const generateMut = useMutation({
    mutationFn: async () => {
      const result = await runBlogGeneration({
        brand: PUBLIC_BLOG_BRAND,
        vertical: "BARBERSHOP",
      });
      if (!result.ok) throw new Error(result.message);
      return result.data;
    },
    onSuccess: (r) => {
      toast.success(r.queued ? "Geração da Sofia concluída" : "Geração já executada hoje");
      qc.invalidateQueries({ queryKey: ["admin-blog-posts"] });
      qc.invalidateQueries({ queryKey: ["admin-blog-generation-status"] });
    },
    onError: (e: Error) =>
      toast.error(mensagemDeErroParaTela(e, "Falha ao gerar o texto. Tente de novo.")),
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FileText className="h-5 w-5 text-primary" />
          <h1 className="text-2xl font-bold">Blog</h1>
        </div>
        <div className="flex items-center gap-2">
          {isPlatformAdmin && (
            <Button
              variant="outline"
              onClick={() => generateMut.mutate()}
              disabled={generateMut.isPending}
              title="Sofia gera um rascunho de post sobre um tema rotativo"
            >
              {generateMut.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4 mr-2" />
              )}
              Gerar com Sofia
            </Button>
          )}
          <Button onClick={openNew}>
            <Plus className="h-4 w-4 mr-2" /> Novo post
          </Button>
        </div>
      </div>

      {showForm && (
        <PostForm
          initial={editing}
          categories={catsQ.data ?? []}
          defaultAuthor={user?.email ?? ""}
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            qc.invalidateQueries({ queryKey: ["admin-blog-posts"] });
          }}
        />
      )}

      <CategoryManager categories={catsQ.data ?? []} />

      {isPlatformAdmin && <BlogGenerationPanel />}

      <Tabs value={tab} onValueChange={(v) => setTab(v as BlogPostStatus)}>
        <TabsList>
          <TabsTrigger value="published">Publicados ({counts.published})</TabsTrigger>
          <TabsTrigger value="draft">Rascunhos ({counts.draft})</TabsTrigger>
          <TabsTrigger value="scheduled">Agendados ({counts.scheduled})</TabsTrigger>
          <TabsTrigger value="failed">Falharam ({counts.failed})</TabsTrigger>
        </TabsList>

        {/* A lista é o painel da aba ativa: sem ele, o aria-controls da aba
            apontava para um id que não existe no DOM. */}
        <TabsContent value={tab} className="mt-6">
          <Card className="p-0 overflow-hidden">
            {postsQ.isLoading ? (
              <div className="p-6 flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
              </div>
            ) : postsQ.isError ? (
              <div className="p-6 text-sm text-destructive">
                Não foi possível carregar os posts. Tente novamente.
              </div>
            ) : !visiblePosts.length ? (
              <div className="p-6 text-muted-foreground text-sm">
                Nenhum post em “{BLOG_STATUS_LABEL[tab]}”.
              </div>
            ) : (
              <div className="divide-y divide-border">
                {visiblePosts.map((p) => (
                  <AdminPostRow
                    key={p.id}
                    post={p}
                    categoryName={categoryNames.get(p.category_id ?? "") ?? null}
                    onEdit={() => openEdit(p)}
                    onDelete={() => deleteMut.mutateAsync(p.id)}
                    onTogglePublish={() =>
                      publishMut.mutate({
                        id: p.id,
                        publish: normalizeBlogStatus(p.status) !== "published",
                      })
                    }
                    busy={publishMut.isPending || deleteMut.isPending}
                  />
                ))}
              </div>
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Origem, marca e vertical vêm do backend; ausentes assumem o padrão atual. */
function postMeta(p: Post) {
  return {
    origin: normalizeBlogOrigin(p.content_origin),
    brand: normalizeBlogBrand(p.brand),
    vertical: normalizeBlogVertical(p.vertical),
    status: normalizeBlogStatus(p.status),
  };
}

function situacaoDoAgendado(quando: string) {
  const data = new Date(quando);
  const dia = diaEmBrasilia(data).split("-").reverse().join("/");
  return data.getTime() < Date.now()
    ? `Era para ter saído em ${dia} e ainda não saiu. A rotina tenta de novo às 8h.`
    : `Agendado para ${dia}; sai na rotina das 8h (horário de Brasília).`;
}

function AdminPostRow({
  post,
  categoryName,
  onEdit,
  onDelete,
  onTogglePublish,
  busy,
}: {
  post: Post;
  categoryName: string | null;
  onEdit: () => void;
  onDelete: () => Promise<unknown>;
  onTogglePublish: () => void;
  busy: boolean;
}) {
  const { origin, vertical, status } = postMeta(post);
  const isPublished = status === "published";
  const falta = avisoDoQueFalta({ ...post, temCapa: Boolean(imagemDaCasa(post.cover_url)) });
  const [confirmandoApagar, setConfirmandoApagar] = useState(false);

  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-muted/40">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-medium">{post.title}</span>
          <Badge
            variant={isPublished ? "default" : status === "failed" ? "destructive" : "secondary"}
          >
            {BLOG_STATUS_LABEL[status]}
          </Badge>
          <Badge variant="outline">{BLOG_VERTICAL_LABEL[vertical]}</Badge>
          <Badge variant="outline" className="gap-1">
            {origin === "AI_GENERATED" ? <Sparkles className="h-3 w-3" /> : null}
            {BLOG_ORIGIN_LABEL[origin]}
          </Badge>
          {categoryName ? <Badge variant="secondary">{categoryName}</Badge> : null}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          /{post.slug}, {post.views_count} views,{" "}
          {post.published_at
            ? `publicado em ${new Date(post.published_at).toLocaleDateString("pt-BR")}`
            : "sem data de publicação"}
          , atualizado em {new Date(post.updated_at).toLocaleDateString("pt-BR")}
        </div>
        {status === "failed" && motivoDaFalha(post.failure_reason) ? (
          <p className="text-xs text-destructive">{motivoDaFalha(post.failure_reason)}</p>
        ) : null}
        {status === "scheduled" && post.scheduled_for ? (
          <p className="text-xs text-muted-foreground">{situacaoDoAgendado(post.scheduled_for)}</p>
        ) : null}
        {status === "draft" && falta ? (
          <p className="text-xs text-muted-foreground">{falta}</p>
        ) : null}
      </div>

      {isPublished ? (
        <Button variant="ghost" size="icon" asChild aria-label="Visualizar">
          <a href={`/blog/${post.slug}`} target="_blank" rel="noreferrer">
            <Eye className="h-4 w-4" />
          </a>
        </Button>
      ) : null}

      <Button variant="ghost" size="sm" onClick={onTogglePublish} disabled={busy}>
        {isPublished ? (
          <>
            <EyeOff className="mr-1 h-4 w-4" /> Despublicar
          </>
        ) : (
          <>
            <Upload className="mr-1 h-4 w-4" /> Publicar
          </>
        )}
      </Button>

      <Button variant="ghost" size="icon" onClick={onEdit} aria-label="Editar">
        <Pencil className="h-4 w-4" />
      </Button>

      <Button
        variant="ghost"
        size="icon"
        aria-label="Apagar"
        onClick={() => setConfirmandoApagar(true)}
      >
        <Trash2 className="h-4 w-4 text-destructive" />
      </Button>
      <ConfirmarAcao
        aberto={confirmandoApagar}
        onFechar={() => setConfirmandoApagar(false)}
        titulo={`Excluir “${post.title}”?`}
        descricao="Esta ação é permanente e remove o artigo do blog público."
        rotuloConfirmar="Excluir"
        onConfirmar={onDelete}
      />
    </div>
  );
}

/**
 * Status da automação diária. Geração por IA e scheduler são responsabilidade
 * do backend (Quest); o frontend apenas consome o contrato.
 */
function BlogGenerationPanel() {
  const statusQ = useQuery({
    queryKey: ["admin-blog-generation-status"],
    queryFn: getBlogGenerationStatus,
    staleTime: 60_000,
  });

  const result = statusQ.data;

  return (
    <Card className="p-4">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-primary" />
        <h2 className="font-semibold">Automação diária de conteúdo</h2>
      </div>
      {statusQ.isLoading ? (
        <p className="mt-2 text-sm text-muted-foreground">Verificando status…</p>
      ) : result && result.ok ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {result.data.enabled ? "Ativa" : "Desativada"}, última execução:{" "}
          {result.data.last_run_at
            ? new Date(result.data.last_run_at).toLocaleString("pt-BR")
            : "nunca"}
          , gerados hoje: {result.data.generated_today}
        </p>
      ) : (
        <AvisoDeErro
          className="mt-2"
          mensagem="Não foi possível ler a situação da automação."
          onTentar={() => void statusQ.refetch()}
          tentando={statusQ.isFetching}
        />
      )}
    </Card>
  );
}

function PostForm({
  initial,
  categories,
  defaultAuthor,
  onClose,
  onSaved,
}: {
  initial: Post | null;
  categories: Category[];
  defaultAuthor: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [excerpt, setExcerpt] = useState(initial?.excerpt ?? "");
  const [content, setContent] = useState(initial?.content_md ?? "");
  const [capa, setCapa] = useState<FotoEscolhida>(undefined);
  const [categoryId, setCategoryId] = useState(initial?.category_id ?? "");
  const [authorName, setAuthorName] = useState(initial?.author_name ?? defaultAuthor);
  const [status, setStatus] = useState<string>(
    // "falhou" não é escolha: editar volta a rascunho
    initial?.status && initial.status !== "failed" ? initial.status : "draft",
  );
  const diaAgendado =
    initial?.status === "scheduled" && initial.scheduled_for
      ? diaEmBrasilia(new Date(initial.scheduled_for))
      : "";
  const [dia, setDia] = useState(diaAgendado);
  const [seoTitle, setSeoTitle] = useState(initial?.seo_title ?? "");
  const [seoDesc, setSeoDesc] = useState(initial?.seo_description ?? "");
  const [compartilhar, setCompartilhar] = useState<FotoEscolhida>(undefined);
  const [saving, setSaving] = useState(false);
  // capa e compartilhar podem ser preparadas ao mesmo tempo
  const [preparos, setPreparos] = useState(0);
  const contarPreparo = (comecou: boolean) => setPreparos((n) => n + (comecou ? 1 : -1));

  // já enviadas: se salvar o artigo falhar, a nova tentativa não manda (nem guarda) a mesma imagem de novo
  const enviadas = useRef(new Map<string, string>());

  const autoSlug = useMemo(() => slugify(title), [title]);
  const aviso =
    avisoDoQueFalta({
      title,
      slug: slug || autoSlug,
      excerpt,
      content_md: content,
      category_id: categoryId,
      temCapa: capa === undefined ? Boolean(imagemDaCasa(initial?.cover_url)) : capa !== null,
      seo_title: seoTitle,
      seo_description: seoDesc,
    }) ?? motivoDaFalha(initial?.failure_reason);
  const finalSlug = slug.trim() || autoSlug;

  async function handleSave() {
    if (!title.trim()) return toast.error("Título obrigatório");
    if (!finalSlug) return toast.error("Informe o endereço do artigo");
    setSaving(true);
    try {
      const enviar = async (foto: FotoEscolhida, gravada: string | null | undefined) => {
        if (!foto) return foto === null ? null : (gravada ?? null);
        const url =
          enviadas.current.get(foto) ??
          (await enviarImagemDoBlog({ data: { fotoBase64: foto } })).url;
        enviadas.current.set(foto, url);
        return url;
      };
      const coverUrl = await enviar(capa, initial?.cover_url);
      // a de compartilhar costuma ser a própria capa: trocou a capa, ela vai junto
      const eraACapa =
        Boolean(initial?.og_image_url) && initial?.og_image_url === initial?.cover_url;
      const ogUrl =
        compartilhar === undefined && eraACapa
          ? coverUrl
          : await enviar(compartilhar, initial?.og_image_url);
      const { falhas } = await salvarPostDoBlog({
        data: {
          id: initial?.id,
          title: title.trim(),
          slug: finalSlug,
          excerpt: excerpt.trim() || null,
          content_md: content,
          cover_url: coverUrl,
          og_image_url: ogUrl,
          category_id: categoryId || null,
          author_name: authorName.trim() || null,
          status: normalizeBlogStatus(status),
          // sem mudar o dia, o agendado segue como está
          agendar_para: status === "scheduled" && dia !== diaAgendado ? dia : undefined,
          seo_title: seoTitle.trim() || null,
          seo_description: seoDesc.trim() || null,
        },
      });
      if (falhas.length > 0) toast.error(oQueFaltaParaPublicar(falhas));
      else toast.success(initial ? "Post atualizado" : "Post criado");
      onSaved();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{initial ? "Editar post" : "Novo post"}</h2>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Fechar">
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid md:grid-cols-2 gap-3">
        {aviso ? (
          <p role="status" className="md:col-span-2 text-sm text-muted-foreground">
            {aviso}
          </p>
        ) : null}
        <div className="md:col-span-2">
          <Label>Título</Label>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <Label>Endereço do artigo (link)</Label>
          <Input
            value={slug}
            placeholder={autoSlug || "auto-do-titulo"}
            onChange={(e) => setSlug(slugify(e.target.value))}
          />
        </div>
        <div>
          <Label>Status</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as Post["status"])}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">Rascunho</SelectItem>
              <SelectItem value="published">Publicado</SelectItem>
              {initial?.status !== "published" ? (
                <SelectItem value="scheduled">Agendado</SelectItem>
              ) : null}
              <SelectItem value="archived">Arquivado</SelectItem>
            </SelectContent>
          </Select>
          {status === "scheduled" ? (
            <div className="mt-2">
              <Label htmlFor="blog-dia">Dia em que sai</Label>
              <Input
                id="blog-dia"
                type="date"
                value={dia}
                min={primeiroDiaPossivel()}
                aria-describedby="blog-dia-ajuda"
                onChange={(e) => setDia(e.target.value)}
              />
              <p id="blog-dia-ajuda" className="mt-1 text-xs text-muted-foreground">
                {AVISO_DO_AGENDAMENTO}
              </p>
            </div>
          ) : null}
        </div>
        <div>
          <Label>Categoria</Label>
          <Select
            value={categoryId || "none"}
            onValueChange={(v) => setCategoryId(v === "none" ? "" : v)}
          >
            <SelectTrigger>
              <SelectValue placeholder="Sem categoria" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Sem categoria</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Autor</Label>
          <Input value={authorName} onChange={(e) => setAuthorName(e.target.value)} />
        </div>
        <div className="md:col-span-2">
          <CampoDeFoto
            id="blog-capa"
            rotulo="Capa"
            ajuda="JPEG, PNG ou WebP, até 10 MB. Sem capa, aparece a imagem padrão do blog."
            gravada={initial?.cover_url}
            mostrar={imagemDaCasa}
            escolhida={capa}
            aoEscolher={setCapa}
            preparar={prepararImagem}
            aoPreparar={contarPreparo}
            desativado={saving}
          />
        </div>
        <div className="md:col-span-2">
          <Label>Resumo (excerpt)</Label>
          <Textarea
            rows={2}
            value={excerpt}
            onChange={(e) => setExcerpt(e.target.value)}
            maxLength={300}
          />
        </div>
        <div className="md:col-span-2">
          <Label>Conteúdo (Markdown)</Label>
          <Textarea
            rows={14}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="font-mono text-sm"
            placeholder="# Título\n\nEscreva em Markdown…"
          />
          <p className="text-xs text-muted-foreground mt-1">
            ~{minutosDeLeitura(content)} min de leitura
          </p>
        </div>
        <div>
          <Label>SEO title</Label>
          <Input value={seoTitle} onChange={(e) => setSeoTitle(e.target.value)} maxLength={70} />
        </div>
        <div>
          <CampoDeFoto
            id="blog-compartilhar"
            rotulo="Imagem ao compartilhar o link"
            ajuda="Sem ela, vai a capa."
            gravada={initial?.og_image_url}
            mostrar={imagemDaCasa}
            escolhida={compartilhar}
            aoEscolher={setCompartilhar}
            preparar={prepararImagem}
            aoPreparar={contarPreparo}
            desativado={saving}
          />
        </div>
        <div className="md:col-span-2">
          <Label>SEO description</Label>
          <Textarea
            rows={2}
            value={seoDesc}
            onChange={(e) => setSeoDesc(e.target.value)}
            maxLength={170}
          />
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
        <Button onClick={handleSave} disabled={saving || preparos > 0}>
          {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
          Salvar
        </Button>
      </div>
    </Card>
  );
}

function CategoryManager({ categories }: { categories: Category[] }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [paraApagar, setParaApagar] = useState<Category | null>(null);

  async function add() {
    const n = name.trim();
    if (!n) return;
    setSaving(true);
    try {
      const { error } = await supabase
        .from("blog_categories")
        .insert({ name: n, slug: slugify(n) });
      if (error) throw error;
      setName("");
      qc.invalidateQueries({ queryKey: ["admin-blog-categories"] });
      toast.success("Categoria criada");
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
    } finally {
      setSaving(false);
    }
  }
  // quem chama é o ConfirmarAcao: a falha sobe e aparece dentro do diálogo
  async function remove(id: string) {
    const { error } = await supabase.from("blog_categories").delete().eq("id", id);
    if (error) throw error;
    qc.invalidateQueries({ queryKey: ["admin-blog-categories"] });
  }

  return (
    <Card className="p-4 space-y-3">
      <h2 className="font-semibold">Categorias</h2>
      <div className="flex gap-2">
        <Input
          placeholder="Nova categoria"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <Button onClick={add} disabled={saving} aria-label="Adicionar categoria">
          <Plus className="h-4 w-4" />
        </Button>
      </div>
      {categories.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhuma categoria ainda.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {categories.map((c) => (
            <Badge
              key={c.id}
              variant="secondary"
              className="cursor-pointer"
              onClick={() => setParaApagar(c)}
              title="Clique para apagar"
            >
              {c.name} <X className="h-3 w-3 ml-1" />
            </Badge>
          ))}
        </div>
      )}
      <ConfirmarAcao
        aberto={paraApagar !== null}
        onFechar={() => setParaApagar(null)}
        titulo="Apagar categoria?"
        descricao={
          paraApagar && (
            <>
              A categoria “{paraApagar.name}” deixa de existir. Os artigos que a usavam continuam no
              blog, sem categoria.
            </>
          )
        }
        rotuloConfirmar="Apagar categoria"
        onConfirmar={() => (paraApagar ? remove(paraApagar.id) : undefined)}
      />
    </Card>
  );
}
