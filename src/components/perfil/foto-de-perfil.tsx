/**
 * Enviar, trocar e remover a própria foto de perfil (migração 20261124002010).
 *
 * O navegador recorta a foto escolhida no quadrado central, reduz a 512 px e
 * reencoda para WebP pelo canvas (o que descarta o EXIF); depois tira qualquer
 * chunk de metadado (o Chromium embute um perfil ICC). O servidor valida os
 * bytes de novo e é o único que grava (foto-de-perfil.functions.ts).
 *
 * - profissional: bucket público; nome aleatório novo a cada envio (fura o cache).
 * - cliente: bucket privado; só URL assinada de 5 min, lida com a sessão de
 *   quem vê (a política de leitura do Storage decide).
 */
import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Camera, Loader2, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { enviarFotoDePerfil, removerFotoDePerfil } from "@/lib/conta/foto-de-perfil.functions";
import {
  BUCKET_DA_FOTO,
  CAMINHO_OPACO,
  TIPOS_DE_ENTRADA,
  textoAlternativoDaFoto,
  type TipoDeFoto,
} from "@/lib/conta/foto-de-perfil";
import { urlDaFotoPropria } from "@/lib/conta/foto-de-perfil-url";
import { prepararFotoDePerfil } from "@/lib/conta/preparar-foto-de-perfil";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/** Validade da URL assinada da foto do cliente (segundos). */
const VALIDADE_URL_ASSINADA = 5 * 60;

type Props = {
  tipo: TipoDeFoto;
  userId: string;
  nome: string | null;
};

export function FotoDePerfil({ tipo, userId, nome }: Props) {
  const enviar = useServerFn(enviarFotoDePerfil);
  const remover = useServerFn(removerFotoDePerfil);
  const entrada = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [ocupado, setOcupado] = useState(false);
  const [versao, setVersao] = useState(0);
  // já renovou a URL assinada depois de um erro da imagem (evita laço)
  const renovou = useRef(false);

  useEffect(() => {
    let cancelado = false;
    (async () => {
      setCarregando(true);
      const coluna = tipo === "profissional" ? "foto_profissional_caminho" : "foto_cliente_caminho";
      const { data } = await supabase
        .from("profiles")
        .select(coluna)
        .eq("id", userId)
        .maybeSingle();
      const caminho = (data as Record<string, string | null> | null)?.[coluna] ?? null;
      let nova: string | null = null;
      if (caminho && CAMINHO_OPACO.test(caminho)) {
        if (tipo === "profissional") {
          // o nome muda a cada envio: a URL nova já fura o cache
          nova = urlDaFotoPropria(caminho);
        } else {
          const { data: assinada } = await supabase.storage
            .from(BUCKET_DA_FOTO.cliente)
            .createSignedUrl(caminho, VALIDADE_URL_ASSINADA);
          nova = assinada?.signedUrl ?? null;
        }
      }
      if (!cancelado) {
        setUrl(nova);
        setCarregando(false);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [tipo, userId, versao]);

  const aoEscolher = async (arquivo: File | undefined) => {
    if (!arquivo) return;
    setOcupado(true);
    try {
      await enviar({ data: { tipo, webpBase64: await prepararFotoDePerfil(arquivo) } });
      toast.success("Foto atualizada.");
      setVersao((v) => v + 1);
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não conseguimos enviar a foto."));
    } finally {
      setOcupado(false);
      if (entrada.current) entrada.current.value = "";
    }
  };

  const aoRemover = async () => {
    setOcupado(true);
    try {
      await remover({ data: { tipo } });
      toast.success("Foto removida.");
      setVersao((v) => v + 1);
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não conseguimos remover a foto."));
    } finally {
      setOcupado(false);
    }
  };

  const alt = textoAlternativoDaFoto(nome);
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted">
        {carregando ? (
          <Loader2
            className="h-5 w-5 animate-spin text-muted-foreground"
            aria-label="Carregando a foto"
          />
        ) : url ? (
          <img
            src={url}
            alt={alt}
            width={80}
            height={80}
            className="h-full w-full object-cover"
            // URL assinada vence em 5 min: se a imagem falhar, gera outra (uma
            // vez por carga bem-sucedida, para não entrar em laço)
            onLoad={() => {
              renovou.current = false;
            }}
            onError={() => {
              if (tipo === "cliente" && !renovou.current) {
                renovou.current = true;
                setVersao((v) => v + 1);
              }
            }}
          />
        ) : (
          <UserRound className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
        )}
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          {tipo === "profissional"
            ? "Aparece na página do estabelecimento e no agendamento, para os clientes."
            : "Só você vê. Os estabelecimentos veem suas iniciais."}{" "}
          JPEG, PNG ou WebP, até 2 MB; a foto é recortada em quadrado.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            ref={entrada}
            type="file"
            accept={TIPOS_DE_ENTRADA.join(",")}
            // quem aciona é o botão ao lado: o campo oculto não entra no Tab nem
            // aparece sem nome para o leitor de tela
            hidden
            id={`foto-${tipo}`}
            onChange={(e) => void aoEscolher(e.target.files?.[0])}
            disabled={ocupado}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={ocupado}
            onClick={() => entrada.current?.click()}
          >
            {ocupado ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Camera className="h-4 w-4" aria-hidden="true" />
            )}
            {url ? "Trocar foto" : "Enviar foto"}
          </Button>
          {url && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={ocupado}
              onClick={() => void aoRemover()}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" /> Remover foto
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
