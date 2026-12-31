import { useEffect, useRef, useState } from "react";

interface ConfirmDialogProps {
  heading: string;
  message: string;
  action: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

export function ConfirmDialog({ heading, message, action, onCancel, onConfirm }: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="modal-sheet"
      aria-label={heading}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2>{heading}</h2>
      <p>{message}</p>
      <div className="modal-actions">
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        <button
          type="button"
          className="danger-btn"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onConfirm();
          }}
        >
          {busy ? "Please wait…" : action}
        </button>
      </div>
    </dialog>
  );
}
