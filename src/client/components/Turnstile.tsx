import { useEffect, useRef, useState } from 'react';

interface TurnstileApi {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ): string;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}
let loading: Promise<TurnstileApi> | undefined;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!loading)
    loading = new Promise<TurnstileApi>((resolve, reject) => {
      const script = document.createElement('script');
      script.src =
        'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.onload = () =>
        window.turnstile
          ? resolve(window.turnstile)
          : reject(new Error('Verification did not load'));
      script.onerror = () => {
        script.remove();
        reject(new Error('Verification did not load'));
      };
      document.head.append(script);
    }).catch((error) => {
      loading = undefined;
      throw error;
    });
  return loading;
}
export function Turnstile({
  siteKey,
  action,
  onToken,
  resetKey,
}: {
  siteKey: string;
  action: 'login' | 'join';
  onToken: (token: string) => void;
  resetKey: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stopped = false;
    let widget: string | undefined;
    onToken('');
    void loadTurnstile()
      .then((api) => {
        if (stopped || !container.current) return;
        widget = api.render(container.current, {
          sitekey: siteKey,
          action,
          callback: onToken,
          'expired-callback': () => onToken(''),
          'error-callback': () => {
            onToken('');
            setFailed(true);
          },
        });
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
      if (widget) window.turnstile?.remove(widget);
    };
  }, [siteKey, action, onToken, resetKey, attempt]);
  return (
    <div className="verification">
      <div ref={container} />
      {failed && (
        <p role="alert">
          Account verification could not load.{' '}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            Retry verification
          </button>
        </p>
      )}
    </div>
  );
}
