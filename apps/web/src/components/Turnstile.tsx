import { useEffect, useRef, useState } from "react";

interface TurnstileApi {
  render: (element: HTMLElement, options: {
    sitekey: string;
    theme: "dark";
    size: "compact" | "flexible";
    callback: (token: string) => void;
    "expired-callback": () => void;
    "error-callback": () => boolean;
  }) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
}

let loading: Promise<TurnstileApi> | undefined;

function loadWidget() {
  const host = window as Window & { turnstile?: TurnstileApi };
  if (host.turnstile) return Promise.resolve(host.turnstile);
  return loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      script.remove();
      loading = undefined;
      reject(new Error("Couldn’t load the verification check."));
    };
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => host.turnstile ? resolve(host.turnstile) : fail();
    script.onerror = fail;
    document.head.appendChild(script);
  });
}

interface Props {
  siteKey: string;
  onToken: (token: string) => void;
  attempts: number;
}

export function Turnstile({ siteKey, onToken, attempts }: Props) {
  const element = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: TurnstileApi; id: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let retried = false;
    setFailed(false);
    onToken("");
    const reset = () => {
      if (!active) return;
      onToken("");
      if (widget.current) widget.current.api.reset(widget.current.id);
    };
    loadWidget().then((api) => {
      if (!active || !element.current) return;
      const id = api.render(element.current, {
        sitekey: siteKey,
        theme: "dark",
        size: element.current.clientWidth < 300 ? "compact" : "flexible",
        callback(token) {
          if (!active) return;
          retried = false;
          setFailed(false);
          onToken(token);
        },
        "expired-callback": reset,
        "error-callback"() {
          if (!active) return true;
          onToken("");
          if (!retried) {
            retried = true;
            queueMicrotask(reset);
          } else setFailed(true);
          return true;
        },
      });
      widget.current = { api, id };
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      if (widget.current) widget.current.api.remove(widget.current.id);
      widget.current = null;
    };
  }, [siteKey, retry, onToken]);

  // The server may have consumed the previous token even when signup failed.
  useEffect(() => {
    if (attempts && widget.current) widget.current.api.reset(widget.current.id);
  }, [attempts]);

  return (
    <div>
      <div ref={element} />
      {failed && (
        <div className="banner err" role="alert">
          Verification failed. <button type="button" onClick={() => setRetry((n) => n + 1)}>Retry</button>
        </div>
      )}
    </div>
  );
}
