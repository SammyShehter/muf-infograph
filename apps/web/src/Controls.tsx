import { type ReactNode, useEffect, useRef } from "react";

export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      className="panel modal"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
export function Confirm({
  title,
  action,
  close,
  confirm,
}: {
  title: string;
  action: string;
  close: () => void;
  confirm: () => void;
}) {
  return (
    <Dialog title={title} close={close}>
      <div className="actions">
        <button type="button" onClick={close}>
          Отмена
        </button>
        <button type="button" className="primary" onClick={confirm}>
          {action}
        </button>
      </div>
    </Dialog>
  );
}
export function Loading() {
  return (
    <div className="skeleton" role="status">
      <span className="sr">Загрузка…</span>
    </div>
  );
}
