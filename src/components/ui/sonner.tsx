import { Toaster as SonnerToaster } from 'sonner';

export function Toaster() {
  return (
    <SonnerToaster
      theme="dark"
      position="bottom-right"
      toastOptions={{
        classNames: {
          toast:
            'rounded-xl border border-border bg-surface text-text shadow-lg font-sans text-[14px]',
          description: 'text-text-muted',
          actionButton: 'bg-primary text-on-primary',
          cancelButton: 'bg-surface-hover text-text',
        },
      }}
    />
  );
}
