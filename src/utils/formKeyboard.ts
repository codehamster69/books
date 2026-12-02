import { getFormFocusTarget } from './formFocus';
import { formShortcuts } from './shortcutRegistry';

export function getEditableFormFields(container: Element): HTMLElement[] {
  const elements = container.querySelectorAll<HTMLElement>(
    'input, textarea, select, [data-form-field]'
  );
  return Array.from(elements).filter(
    (field) =>
      !field.matches(
        ':disabled, [readonly], [aria-disabled="true"], input:is([type="hidden"], [type="button"], [type="submit"], [type="reset"], [type="file"])'
      ) &&
      field.tabIndex >= 0 &&
      field.getClientRects().length > 0 &&
      getComputedStyle(field).visibility === 'visible'
  );
}

export function moveFormFocus(
  event: KeyboardEvent,
  rows: Element[],
  canAddRow = false
): 'add-row' | void {
  if (
    event.key !== formShortcuts.enter.code ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.isComposing ||
    !(event.target instanceof HTMLElement) ||
    event.target.matches('textarea, select, button, [role="button"]')
  ) {
    return;
  }

  const current = event.target;
  const fields = rows.map(getEditableFormFields);
  const row = fields.findIndex((fields) => fields.includes(current));
  if (row === -1) {
    // Focus is on a read-only or otherwise skipped field inside the form:
    // go to the nearest editable field after (or before) it.
    if (!rows.some((r) => r.contains(current)) || event.repeat) {
      return;
    }
    const ordered = event.shiftKey ? fields.flat().reverse() : fields.flat();
    const wanted = event.shiftKey
      ? Node.DOCUMENT_POSITION_PRECEDING
      : Node.DOCUMENT_POSITION_FOLLOWING;
    const next = ordered.find(
      (field) => current.compareDocumentPosition(field) & wanted
    );
    if (next) {
      event.preventDefault();
      next.focus();
    }
    return;
  }

  if (event.repeat) {
    event.preventDefault();
    return;
  }

  const target = getFormFocusTarget(
    fields.map((fields) => fields.map(() => true)),
    { row, field: fields[row].indexOf(current) },
    event.shiftKey ? -1 : 1,
    canAddRow
  );
  if (!target) {
    return;
  }

  event.preventDefault();
  if (target === 'add-row') {
    return target;
  }

  fields[target.row][target.field].focus();
}

export function onFormKeydown(event: KeyboardEvent) {
  if (event.currentTarget instanceof HTMLElement) {
    moveFormFocus(event, [event.currentTarget]);
  }
}
