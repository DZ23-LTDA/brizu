/**
 * Comunicado da plataforma (3469): escrever, publicar, mudar o fim, encerrar e listar. As funções do banco rodam com a
 * sessão de quem chama e conferem lá mesmo o papel e o segundo fator; a guarda daqui dá o erro que a tela sabe explicar.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  alcanceDoComunicado,
  entradaDoComunicado,
  listaDaPlataforma,
  publicoDoComunicado,
  type AlcanceDoComunicado,
  type ComunicadoDaPlataforma,
} from "@/lib/plataforma/comunicado-formulario";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

const FRASES: Record<string, string> = {
  rascunho_inexistente: "Este rascunho não existe mais: já foi publicado ou apagado.",
  comunicado_indisponivel: "Este comunicado já foi encerrado.",
  fim_no_passado: "O fim já passou. Escolha um dia e hora à frente.",
  confirme_sem_oferta: "Confirme que a novidade não oferece plano, desconto nem venda.",
};
function conferir(error: { message: string } | null): void {
  if (error) throw new Error(FRASES[error.message] ?? error.message);
}

const porId = z.object({ id: z.uuid() });

export const platformListarComunicados = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ComunicadoDaPlataforma[]> => {
    await assertSuperAdmin(context);
    const { data, error } = await context.supabase.rpc("brizu_comunicados_da_plataforma");
    conferir(error);
    return listaDaPlataforma.parse(data);
  });

export const platformAlcanceDoComunicado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => publicoDoComunicado.parse(d))
  .handler(async ({ data: publico, context }): Promise<AlcanceDoComunicado> => {
    await assertSuperAdmin(context);
    const { data, error } = await context.supabase.rpc("brizu_comunicado_alcance", {
      _publico: publico.tipo,
      _alvo: publico.tipo === "todos" ? null : publico.alvo,
    });
    conferir(error);
    return alcanceDoComunicado.parse(data);
  });

export const platformGuardarComunicado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => entradaDoComunicado.parse(d))
  .handler(async ({ data: c, context }): Promise<{ id: string }> => {
    await assertSuperAdmin(context);
    const { data, error } = await context.supabase.rpc("brizu_comunicado_guardar", {
      _id: c.id,
      _tipo: c.tipo,
      _titulo: c.titulo,
      _texto: c.texto,
      _aparece_em: c.apareceEm,
      _comeca_em: c.comecaEm,
      _termina_em: c.terminaEm,
      _publico: c.publico.tipo,
      _alvo: c.publico.tipo === "todos" ? null : c.publico.alvo,
      _mostrar_ao_cliente: c.aoCliente,
      _por_email: c.porEmail,
    });
    conferir(error);
    return { id: z.uuid().parse(data) };
  });

export const platformPublicarComunicado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porId.extend({ semOferta: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { error } = await context.supabase.rpc("brizu_comunicado_publicar", {
      _id: data.id,
      _sem_oferta: data.semOferta,
    });
    conferir(error);
    return { ok: true };
  });

export const platformMudarFimDoComunicado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porId.extend({ terminaEm: z.iso.datetime({ offset: true }) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { error } = await context.supabase.rpc("brizu_comunicado_mudar_fim", {
      _id: data.id,
      _termina_em: data.terminaEm,
    });
    conferir(error);
    return { ok: true };
  });

export const platformEncerrarComunicado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porId.parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { error } = await context.supabase.rpc("brizu_comunicado_encerrar", { _id: data.id });
    conferir(error);
    return { ok: true };
  });

export const platformApagarRascunhoDeComunicado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porId.parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { error } = await context.supabase.rpc("brizu_comunicado_apagar_rascunho", {
      _id: data.id,
    });
    conferir(error);
    return { ok: true };
  });

export const platformQuemLeuComunicado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => porId.parse(d))
  .handler(async ({ data: { id }, context }) => {
    await assertSuperAdmin(context);
    const { data, error } = await context.supabase.rpc("brizu_comunicado_quem_leu", { _id: id });
    conferir(error);
    return data ?? [];
  });
