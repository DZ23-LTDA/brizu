/**
 * Enviar e remover a própria foto de perfil (migração 20261124002010).
 *
 * Só estas funções gravam nos buckets de foto (D2): como service role, depois
 * de validar os bytes (validarWebpDaFoto). O cliente nunca escolhe o caminho
 * nem o bucket além do tipo da foto, e não há política de escrita no Storage
 * para authenticated. Nome opaco: cada envio grava um arquivo novo,
 * <pasta>/<aleatório>.webp, marca o caminho em profiles e esvazia o resto da
 * pasta (a foto anterior e qualquer sobra de falha antiga).
 *
 * Reserva por usuário: uma operação de cada vez. A marca só é gravada se a
 * reserva ainda for desta operação (marcarFoto confere o token no banco); se
 * ela venceu e outra tomou, esta não grava nada e apaga só o próprio arquivo
 * (nome único: não é o da outra).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { exigirAparelhoProvado } from "@/lib/conta/aparelho-a-confirmar.server";
import { logger } from "@/lib/infra/logger";
import {
  BUCKET_DA_FOTO,
  MAX_BYTES_DA_FOTO,
  bytesDoBase64,
  caminhoDaFoto,
  novoNomeDaFoto,
  validarWebpDaFoto,
  type TipoDeFoto,
} from "@/lib/conta/foto-de-perfil";
import {
  apagarCaminhos,
  arquivosDaPasta,
  caminhoAtual,
  liberarFotos,
  marcarFoto,
  pastaDaFoto,
  prorrogarFotos,
  reservarFotos,
} from "@/lib/conta/foto-de-perfil.server";

const tipo = z.enum(["profissional", "cliente"]);
const envio = z.object({
  tipo,
  // base64 de até MAX_BYTES_DA_FOTO (4/3 do tamanho, arredondado)
  webpBase64: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_BYTES_DA_FOTO * 4) / 3) + 4),
});

// A foto de profissional vai para um bucket público: só quem tem ficha ATIVA
// de profissional pode pôr uma, para o bucket não virar hospedagem aberta.
async function eProfissional(userId: string) {
  const { count, error } = await supabaseAdmin
    .from("professionals")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("active", true);
  if (error) throw new Error("Não conseguimos conferir seu cadastro agora. Tente de novo.");
  return (count ?? 0) > 0;
}

/** Teto de trocas e remoções de foto por pessoa (cada envio grava até 100 KB). */
async function limitarTrocas(userId: string) {
  const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
  const rl = await checkRateLimit(`foto-de-perfil:${userId}`, 20, 3600);
  if (!rl.allowed)
    throw new Error("Muitas trocas de foto em pouco tempo. Tente de novo mais tarde.");
}

const EM_ANDAMENTO = "Outra troca da sua foto está em andamento. Tente de novo em instantes.";
const DEMOROU = "A troca da foto demorou demais e foi cancelada. Tente de novo.";

/**
 * Roda `fazer` com a reserva das fotos do usuário (ver reservarFotos). Sempre
 * solta a reserva no fim (só a própria).
 */
async function comReserva<T>(userId: string, fazer: (reserva: string) => Promise<T>): Promise<T> {
  const reserva = await reservarFotos(userId);
  if (!reserva) throw new Error(EM_ANDAMENTO);
  try {
    return await fazer(reserva);
  } finally {
    await liberarFotos(userId, reserva);
  }
}

/**
 * Tira da pasta tudo que não for `manter` (a foto anterior e sobras), só
 * enquanto a reserva ainda for desta operação. Falha só vai para o log: a
 * próxima troca ou a exclusão da conta esvaziam a pasta de novo.
 */
async function varrerPasta(
  userId: string,
  reserva: string,
  t: TipoDeFoto,
  pasta: string,
  manter: string | null,
) {
  const bucket = BUCKET_DA_FOTO[t];
  const lista = await arquivosDaPasta(bucket, pasta);
  if (!lista) return;
  const sobras = lista.filter((c) => c !== manter);
  if (!sobras.length || !(await prorrogarFotos(userId, reserva))) return;
  if (!(await apagarCaminhos(bucket, sobras)))
    logger.error("[foto-de-perfil] sobras na pasta não foram apagadas", { tipo: t });
}

export const enviarFotoDePerfil = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => envio.parse(d))
  .handler(async ({ data, context }) => {
    const userId = context.userId;
    await exigirAparelhoProvado(context.supabase);
    await limitarTrocas(userId);
    if (data.tipo === "profissional" && !(await eProfissional(userId)))
      throw new Error("A foto de profissional é só para quem tem cadastro de profissional.");
    const bytes = bytesDoBase64(data.webpBase64);
    if (!bytes) throw new Error("Arquivo inválido.");
    const validacao = validarWebpDaFoto(bytes);
    if (!validacao.ok) {
      logger.warn("[foto-de-perfil] envio recusado", { tipo: data.tipo, motivo: validacao.motivo });
      throw new Error("Não aceitamos esta imagem. Escolha uma foto JPEG, PNG ou WebP.");
    }
    const bucket = BUCKET_DA_FOTO[data.tipo];
    return comReserva(userId, async (reserva) => {
      const pasta = await pastaDaFoto(userId, data.tipo);
      const antigo = await caminhoAtual(userId, data.tipo);
      const novo = caminhoDaFoto(pasta, novoNomeDaFoto());
      const { error } = await supabaseAdmin.storage.from(bucket).upload(novo, bytes, {
        contentType: "image/webp",
        upsert: false,
        cacheControl: "3600",
      });
      if (error) {
        logger.error("[foto-de-perfil] falha ao gravar", { tipo: data.tipo, erro: error.message });
        throw new Error("Não conseguimos salvar a foto agora. Tente de novo.");
      }
      const em = new Date().toISOString();
      let marcou = false;
      let erro: unknown = null;
      try {
        marcou = await marcarFoto(userId, reserva, data.tipo, em, novo);
      } catch (e) {
        erro = e;
      }
      if (!marcou) {
        // a marca não foi gravada (falha, ou a reserva venceu e outra operação
        // tomou): sai só o arquivo novo, que é desta operação (nome único)
        if (!(await apagarCaminhos(bucket, [novo])))
          logger.error("[foto-de-perfil] arquivo novo ficou sem marca e não foi apagado", {
            tipo: data.tipo,
          });
        throw erro ?? new Error(DEMOROU);
      }
      // a anterior sai pelo caminho marcado (não depende da listagem); a
      // varredura tira as sobras de falhas antigas
      if (antigo && antigo !== novo && !(await apagarCaminhos(bucket, [antigo])))
        logger.error("[foto-de-perfil] foto anterior não foi apagada", { tipo: data.tipo });
      await varrerPasta(userId, reserva, data.tipo, pasta, novo);
      return { em };
    });
  });

export const removerFotoDePerfil = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ tipo }).parse(d))
  .handler(async ({ data, context }) => {
    const userId = context.userId;
    await exigirAparelhoProvado(context.supabase);
    await limitarTrocas(userId);
    return comReserva(userId, async (reserva) => {
      // primeiro apaga o arquivo, depois desmarca: se o Storage falhar, a marca
      // continua e a pessoa pode tentar de novo (apagar o que já não existe é
      // sucesso). Ao contrário, a foto ficaria no bucket sem marca nenhuma.
      const atual = await caminhoAtual(userId, data.tipo);
      // a reserva ainda é desta operação antes de apagar (senão a marca ficaria
      // apontando para um arquivo que já não existe)
      if (!(await prorrogarFotos(userId, reserva))) throw new Error(DEMOROU);
      if (atual && !(await apagarCaminhos(BUCKET_DA_FOTO[data.tipo], [atual])))
        throw new Error("Não conseguimos remover a foto agora. Tente de novo.");
      if (!(await marcarFoto(userId, reserva, data.tipo, null, null))) throw new Error(DEMOROU);
      // sobras de falhas antigas na pasta saem também
      await varrerPasta(userId, reserva, data.tipo, await pastaDaFoto(userId, data.tipo), null);
      return { ok: true as const };
    });
  });
