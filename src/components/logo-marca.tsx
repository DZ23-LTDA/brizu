import { cn } from "@/lib/utils";

/**
 * Logos oficiais de marcas de terceiros (WhatsApp, redes sociais, login).
 * Arquivos em public/brand/logos/, obtidos pelo logo.dev (logos públicos das marcas,
 * usados só para identificar o serviço, como pedem as diretrizes de cada uma).
 * Nada de ícone genérico no lugar da marca: o cliente reconhece o logo.
 */
const MARCAS = {
  whatsapp: {
    src: "/brand/logos/whatsapp.webp",
    nome: "WhatsApp",
    redondo: false,
    inverteNoEscuro: false,
  },
  instagram: {
    src: "/brand/logos/instagram.png",
    nome: "Instagram",
    redondo: false,
    inverteNoEscuro: false,
  },
  // vêm com fundo branco quadrado: o recorte redondo segue o formato da marca
  facebook: {
    src: "/brand/logos/facebook.png",
    nome: "Facebook",
    redondo: true,
    inverteNoEscuro: false,
  },
  tiktok: { src: "/brand/logos/tiktok.png", nome: "TikTok", redondo: true, inverteNoEscuro: false },
  google: {
    src: "/brand/logos/google.png",
    nome: "Google",
    redondo: false,
    inverteNoEscuro: false,
  },
  // a maçã é preta: no tema escuro fica branca para não sumir
  apple: { src: "/brand/logos/apple.png", nome: "Apple", redondo: false, inverteNoEscuro: true },
} as const;

export type Marca = keyof typeof MARCAS;

type Props = {
  marca: Marca;
  className?: string;
  /**
   * true (padrão) quando o nome da marca já aparece no texto ou no aria-label
   * do botão ao lado; false quando o logo é a única indicação.
   */
  decorativo?: boolean;
};

export function LogoMarca({ marca, className, decorativo = true }: Props) {
  const m = MARCAS[marca];
  return (
    <img
      src={m.src}
      alt={decorativo ? "" : m.nome}
      aria-hidden={decorativo ? true : undefined}
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      draggable={false}
      className={cn(
        "inline-block h-4 w-4 shrink-0 object-contain",
        m.redondo && "rounded-full",
        m.inverteNoEscuro && "dark:invert",
        className,
      )}
    />
  );
}

/** Mesma forma dos ícones (recebem className): servem onde se usa um ícone. */
export const IconeWhatsApp = ({ className }: { className?: string }) => (
  <LogoMarca marca="whatsapp" className={className} />
);
export const IconeGoogle = ({ className }: { className?: string }) => (
  <LogoMarca marca="google" className={className} />
);
