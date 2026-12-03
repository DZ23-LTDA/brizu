import type { ReactNode } from "react";
import { PublicHeader } from "./public-header";
import { PublicFooter } from "./public-footer";

interface PublicLayoutProps {
  children: ReactNode;
  /** Mantido por compatibilidade; a sobrancelha não é mais exibida (proposta Hallmark, item 13). */
  eyebrow?: string;
  title: string;
  subtitle?: string;
}

export function PublicLayout({ children, title, subtitle }: PublicLayoutProps) {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <PublicHeader />
      <main className="flex-1 pt-32 sm:pt-36">
        <section className="border-b border-border bg-surface">
          <div className="mx-auto max-w-4xl px-4 py-12 md:py-16">
            <h1 className="text-3xl font-extrabold tracking-tight md:text-5xl">{title}</h1>
            {subtitle ? (
              <p className="mt-4 max-w-2xl text-base text-muted-foreground md:text-lg">
                {subtitle}
              </p>
            ) : null}
          </div>
        </section>
        <div className="mx-auto max-w-4xl px-4 py-12 md:py-16">{children}</div>
      </main>
      <PublicFooter />
    </div>
  );
}
