import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { setShopAiAutoReply } from "@/lib/sofia/sofia-barber.functions";

const TOGGLE_TIMEOUT_MS = 8_000;

export function SofiaAutoReplyToggle({ shopId, enabled }: { shopId: string; enabled: boolean }) {
  const toggle = useServerFn(setShopAiAutoReply);
  const [current, setCurrent] = useState(enabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    requestIdRef.current += 1;
    setCurrent(enabled);
    setSaving(false);
    setError(null);
  }, [shopId, enabled]);

  async function handleClick() {
    if (saving) return;

    const next = !current;
    const requestId = ++requestIdRef.current;
    setSaving(true);
    setError(null);
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error("sofia_auto_reply_timeout")),
          TOGGLE_TIMEOUT_MS,
        );
        void toggle({ data: { shop_id: shopId, enabled: next } }).then(() => resolve(), reject);
      });
      if (requestIdRef.current !== requestId) return;
      setCurrent(next);
    } catch {
      if (requestIdRef.current !== requestId) return;
      setError("Não foi possível salvar agora. Tente de novo.");
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (requestIdRef.current === requestId) setSaving(false);
    }
  }

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <h2 className="font-semibold">Resposta automática da Sofia</h2>
          <p className="text-sm text-muted-foreground">
            {current
              ? "Ligada: a Sofia responde as mensagens do WhatsApp automaticamente."
              : "Desligada: as mensagens chegam e ficam sem resposta automática."}
          </p>
          {error ? (
            <p role="alert" className="text-sm text-destructive mt-1">
              {error}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant={current ? "outline" : "default"}
          onClick={handleClick}
          disabled={saving}
          aria-pressed={current}
          aria-label={
            current
              ? "Desligar a resposta automática da Sofia"
              : "Ligar a resposta automática da Sofia"
          }
        >
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
          {current ? "Desligar" : "Ligar"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground mt-3">
        Estado atual: <b>{current ? "ligada" : "desligada"}</b>
      </p>
    </Card>
  );
}
