// Accessible confirmation dialog built on the native <dialog> element, which
// handles focus, the Escape key and the dark backdrop for us.
import { useEffect, useId, useRef } from 'react';

function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = 'Confirm',
  confirmVariant = 'danger', // 'danger' | 'primary'
  busyLabel = 'Working…',
  busy = false,
  error = '',
  onConfirm,
  onCancel,
}) {
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  // Unique ids: one page can hold several dialogs (approve the report, create a FlowPilot Bug, …),
  // and each must be announced with its own title.
  const id = `confirm-${useId().replace(/:/g, '')}`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && !dialog.open) {
      dialog.showModal();
      cancelRef.current?.focus(); // the safe choice gets focus first
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleCancelEvent(event) {
    // Escape key: let React state drive closing, and ignore it while busy.
    event.preventDefault();
    if (!busy) onCancel();
  }

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onCancel={handleCancelEvent}
    >
      <h2 id={`${id}-title`} className="confirm-title">
        {title}
      </h2>
      <div id={`${id}-body`} className="confirm-body">
        {children}
      </div>
      {error && (
        <p className="confirm-error" role="alert">
          {error}
        </p>
      )}
      <div className="confirm-actions">
        <button ref={cancelRef} type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className={`btn btn-${confirmVariant}`} onClick={onConfirm} disabled={busy}>
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

export default ConfirmDialog;
