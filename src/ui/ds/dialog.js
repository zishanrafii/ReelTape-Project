// src/ui/ds/dialog.js
// Accessible modal built on the native <dialog> element (focus trap, Esc to
// close, inert background, focus restore are provided by the browser).
// confirmDialog() is the promise-based replacement for window.confirm() that
// later phases will adopt; Phase 1 only provides the primitive.

export function confirmDialog({ title, message = '', confirmLabel = 'OK', cancelLabel = 'Cancel', destructive = false } = {}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    const titleId = `dlg-title-${Math.random().toString(36).slice(2, 8)}`;
    const descId = `${titleId}-desc`;
    dlg.setAttribute('aria-labelledby', titleId);
    dlg.setAttribute('aria-describedby', descId);

    const head = document.createElement('div'); head.className = 'dialog-head';
    const h = document.createElement('h2'); h.className = 'dialog-title'; h.id = titleId; h.textContent = title || '';
    head.appendChild(h);
    const body = document.createElement('div'); body.className = 'dialog-body'; body.id = descId; body.textContent = message; // textContent: safe for user-controlled names
    const actions = document.createElement('div'); actions.className = 'dialog-actions';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = cancelLabel; cancel.className = 'ghost';
    const ok = document.createElement('button'); ok.type = 'button'; ok.textContent = confirmLabel; ok.className = destructive ? 'danger' : 'primary';
    actions.append(cancel, ok);
    dlg.append(head, body, actions);
    document.body.appendChild(dlg);

    let result = false;
    ok.addEventListener('click', () => { result = true; dlg.close(); });
    cancel.addEventListener('click', () => { result = false; dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });   // Esc also lands here with result=false
    dlg.showModal();
    (destructive ? cancel : ok).focus();      // destructive actions default to the safe choice
  });
}

// Text prompt in the same accessible <dialog> (replaces window.prompt for new code).
// `validate(raw)` -> { ok, value, error }; the dialog stays open and shows the
// error (with aria-invalid + a described-by message) until the value is valid.
// Resolves to the validated value, or null if cancelled (Cancel button or Esc).
export function promptDialog({ title, label = 'Name', value = '', confirmLabel = 'Save', cancelLabel = 'Cancel', validate = (v) => ({ ok: true, value: v, error: null }) } = {}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    const uid = Math.random().toString(36).slice(2, 8);
    const titleId = `dlg-title-${uid}`, inputId = `dlg-input-${uid}`, errId = `dlg-err-${uid}`;
    dlg.setAttribute('aria-labelledby', titleId);

    const head = document.createElement('div'); head.className = 'dialog-head';
    const h = document.createElement('h2'); h.className = 'dialog-title'; h.id = titleId; h.textContent = title || ''; head.appendChild(h);
    const body = document.createElement('div'); body.className = 'dialog-body';
    const field = document.createElement('div'); field.className = 'field';
    const lab = document.createElement('label'); lab.htmlFor = inputId; lab.textContent = label;
    const input = document.createElement('input'); input.type = 'text'; input.id = inputId; input.value = value; input.autocomplete = 'off'; input.spellcheck = false;
    const err = document.createElement('span'); err.id = errId; err.className = 'field-error-text'; err.hidden = true; err.setAttribute('role', 'alert');
    field.append(lab, input, err); body.appendChild(field);
    const actions = document.createElement('div'); actions.className = 'dialog-actions';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'ghost'; cancel.textContent = cancelLabel;
    const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'primary'; ok.textContent = confirmLabel;
    actions.append(cancel, ok);
    dlg.append(head, body, actions);
    document.body.appendChild(dlg);

    let result = null;
    function submit() {
      const r = validate(input.value);
      if (!r.ok) {
        err.textContent = r.error || 'Invalid value.'; err.hidden = false;
        input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', errId); field.classList.add('field-error');
        input.focus();
        return;
      }
      result = r.value; dlg.close();
    }
    ok.addEventListener('click', submit);
    cancel.addEventListener('click', () => dlg.close());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.addEventListener('input', () => { err.hidden = true; input.removeAttribute('aria-invalid'); field.classList.remove('field-error'); });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    dlg.showModal();
    input.focus(); input.select();
  });
}
