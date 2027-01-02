// Closes any open modal <dialog> when a click starts and ends on its backdrop.
// It goes through the dialog's cancel event, so each dialog's onCancel guard (busy, unsaved choices) still applies, as with Escape.
const outside = (dialog: HTMLDialogElement, event: MouseEvent) => {
  const box = dialog.getBoundingClientRect();
  return (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  );
};

let pressed: HTMLDialogElement | null = null;
document.addEventListener(
  "mousedown",
  (event) => {
    pressed =
      event.target instanceof HTMLDialogElement && outside(event.target, event)
        ? event.target
        : null;
  },
  true,
);
document.addEventListener("click", (event) => {
  const dialog = event.target;
  if (
    !(dialog instanceof HTMLDialogElement) ||
    !dialog.open ||
    dialog.hasAttribute?.("data-no-backdrop-close") ||
    pressed !== dialog ||
    !outside(dialog, event)
  )
    return;
  if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
});
