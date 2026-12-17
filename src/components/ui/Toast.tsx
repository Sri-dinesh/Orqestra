import { useEffect } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useEditorStore } from '@/state/stores/editor-store';

export function Toast() {
  const toast = useEditorStore((s) => s.lastToast);
  const clearToast = useEditorStore((s) => s.clearToast);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clearToast, 4000);
    return () => clearTimeout(t);
  }, [toast, clearToast]);

  if (!toast) return null;
  const tone = toast.kind === 'success'
    ? {
        Icon: CheckCircle2,
        surface: 'border-[#b9dfc2] bg-[#eef8f0] text-[#185c2c] dark:border-[#315e3c] dark:bg-[#17251b] dark:text-[#b8e6c2]',
        icon: 'text-[#23833d] dark:text-[#78ce8a]',
      }
    : toast.kind === 'error'
      ? {
          Icon: AlertCircle,
          surface: 'border-[#f0c1c1] bg-[#fff1f1] text-[#8c2525] dark:border-[#6b3434] dark:bg-[#2a1919] dark:text-[#f2baba]',
          icon: 'text-[#bd3434] dark:text-[#f07878]',
        }
      : {
          Icon: Info,
          surface: 'border-[#e6d4a3] bg-[#fff9e9] text-[#76520c] dark:border-[#66532a] dark:bg-[#282216] dark:text-[#ecd69b]',
          icon: 'text-[#a9760b] dark:text-[#e2bb55]',
        };
  const Icon = tone.Icon;
  return (
    <div
      role={toast.kind === 'error' ? 'alert' : 'status'}
      aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
      className={`fixed inset-x-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-50 mx-auto flex w-auto max-w-[26rem] items-center gap-3 rounded-lg border px-4 py-3.5 text-sm font-medium shadow-[0_8px_24px_rgba(18,20,23,0.14)] sm:inset-x-auto sm:right-5 sm:mx-0 ${tone.surface}`}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/70 dark:bg-black/20" aria-hidden="true">
        <Icon className={`h-[18px] w-[18px] ${tone.icon}`} strokeWidth={2.2} />
      </span>
      <p className="min-w-0 flex-1 leading-5">{toast.message}</p>
      <button
        type="button"
        onClick={clearToast}
        aria-label="Dismiss notification"
        className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-current/70 transition-colors hover:bg-black/5 hover:text-current focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-current dark:hover:bg-white/10"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
