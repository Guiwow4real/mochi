/**
 * A decision that needs the user's full attention is a dialog, not another row in the flow.
 *
 * Native `<dialog>` gives the focus trap, the backdrop and the Escape key for free; everything
 * here is presentation. Nothing opens a dialog for information the user can ignore.
 */
import type { ComponentChildren } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

export type DialogAction = {
  label: string
  kind?: 'primary' | 'ghost' | 'plain'
  onClick: () => void
}

export function ConfirmDialog(props: {
  open: boolean
  title: string
  icon?: string
  children: ComponentChildren
  actions: DialogAction[]
  onDismiss: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (props.open && !dialog.open) dialog.showModal()
    if (!props.open && dialog.open) dialog.close()
  }, [props.open])

  return (
    <dialog
      ref={ref}
      class="dialog"
      aria-labelledby="dialog-title"
      onClose={() => props.onDismiss()}
      onCancel={(event) => {
        event.preventDefault()
        props.onDismiss()
      }}
    >
      <div class="dialog-head">
        {props.icon && (
          <svg class="icon" aria-hidden="true" viewBox="0 0 24 24">
            <use href={`#i-${props.icon}`} />
          </svg>
        )}
        <h2 id="dialog-title">{props.title}</h2>
      </div>
      <div class="dialog-body">{props.children}</div>
      <div class="dialog-actions">
        {props.actions.map((action) => (
          <button
            key={action.label}
            class={`b ${action.kind ?? 'ghost'}`}
            onClick={action.onClick}
            autofocus={action.kind === 'primary'}
          >
            {action.label}
          </button>
        ))}
      </div>
    </dialog>
  )
}