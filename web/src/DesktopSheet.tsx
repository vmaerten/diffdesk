import { useEffect, useId, useRef, type ReactNode } from 'react'

/**
 * A macOS sheet: a modal dialog over the window, closed by Escape or its close button.
 * With `dismiss="done"`, `actions` sit before a primary Done; with `"cancel"`, a plain
 * Cancel comes first and the last action is the sheet's primary one.
 */
export default function DesktopSheet({
  open,
  title,
  className,
  onClose,
  actions,
  dismiss = 'done',
  children,
}: {
  open: boolean
  title: string
  className: string
  onClose: () => void
  actions?: ReactNode
  dismiss?: 'done' | 'cancel'
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal()
    else if (!open && dialog.current?.open) dialog.current.close()
  }, [open])
  return (
    <dialog
      ref={dialog}
      className={`desktop-sheet ${className}`}
      aria-labelledby={titleId}
      onCancel={onClose}
      onClose={onClose}
    >
      <h2 id={titleId}>{title}</h2>
      <div className="desktop-sheet-body">{children}</div>
      <footer>
        {dismiss === 'cancel' && (
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
        )}
        {actions}
        {dismiss === 'done' && (
          <button type="button" className="button primary" onClick={onClose}>
            Done
          </button>
        )}
      </footer>
    </dialog>
  )
}
