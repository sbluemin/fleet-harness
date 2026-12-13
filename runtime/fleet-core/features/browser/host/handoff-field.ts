// 격리된 문맥에서 같은 DOM 노드를 인계 직전과 반환 직후에 읽는다. 이름이나 CSS 선택자로 다시 찾지 않는다.
export const HANDOFF_FIELD_FUNCTION = String.raw`function(reveal) {
  let el = this instanceof Element ? this : this?.parentElement ?? null;
  if (!el) return null;
  if (el.matches('option, optgroup')) el = el.closest('select');
  if (!el || el.ownerDocument !== document || !el.isConnected) return null;

  const nativeControls = 'input, select, textarea';
  const ariaRoles = new Set([
    'combobox', 'listbox', 'switch', 'checkbox', 'radio', 'radiogroup',
    'slider', 'spinbutton', 'textbox', 'searchbox', 'menuitemcheckbox', 'menuitemradio',
  ]);
  const allControls = [
    nativeControls,
    '[role="combobox"]', '[role="listbox"]', '[role="switch"]', '[role="checkbox"]',
    '[role="radio"]', '[role="radiogroup"]', '[role="slider"]', '[role="spinbutton"]',
    '[role="textbox"]', '[role="searchbox"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
    '[contenteditable="true"]', '[contenteditable=""]', '[contenteditable="plaintext-only"]',
    '[aria-pressed="true"]', '[aria-pressed="false"]', '[aria-pressed="mixed"]',
  ].join(', ');

  const isContentEditableRoot = node => node instanceof HTMLElement
    && node.hasAttribute('contenteditable')
    && (node.getAttribute('contenteditable') || '').trim().toLowerCase() !== 'false';
  const isPressedToggle = node => node.hasAttribute('aria-pressed')
    && /^(true|false|mixed)$/i.test((node.getAttribute('aria-pressed') || '').trim());

  const roleOf = node => (node.getAttribute('role') || '').trim().toLowerCase();
  const controlKind = node => {
    if (node instanceof HTMLSelectElement) return 'select';
    if (node instanceof HTMLTextAreaElement) return 'textarea';
    if (node instanceof HTMLInputElement) {
      if (/^(hidden|button|submit|reset|image|file|password)$/i.test(node.type)) return null;
      return 'input:' + (node.type || 'text').toLowerCase();
    }
    const role = roleOf(node);
    if (ariaRoles.has(role)) return 'role:' + role;
    if (isContentEditableRoot(node)) return 'contenteditable';
    if (isPressedToggle(node)) return 'aria-pressed';
    return null;
  };

  const kind = controlKind(el);
  if (!kind) return null;

  const visible = node => node.isConnected && !node.closest('[hidden], [aria-hidden="true"]')
    && (typeof node.checkVisibility !== 'function' || node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
    && node.getClientRects().length > 0;

  if (reveal) {
    if (!visible(el)
      || el.matches(':disabled, [readonly], [aria-readonly="true"]')
      || el.closest('[inert], [aria-disabled="true"]')) return null;
  }

  // 민감 필드는 값 비교와 라벨 노출을 모두 차단한다.
  const sensitivePattern = /password|passwd|passcode|secret|token|api[ _-]?key|pin\b|otp|one-time|verification|cc-|card|cvv|cvc|webauthn|비밀|암호|인증|보안|카드|주민|계좌|토큰/i;
  const isSensitiveNode = (node, extraLabel = '') => {
    if ((node.getAttribute('type') || '').trim().toLowerCase() === 'password'
      || /^(circle|disc|square)$/i.test(getComputedStyle(node).webkitTextSecurity || '')) return true;
    const clues = [
      node.id,
      node.getAttribute('name'),
      node.getAttribute('autocomplete'),
      node.getAttribute('placeholder'),
      node.getAttribute('aria-label'),
      extraLabel,
    ].filter(Boolean).join(' ');
    return sensitivePattern.test(clues);
  };

  // 라벨 안에 든 선택지, 현재 입력값, 보이지 않는 설명은 요청에 붙이지 않는다.
  const labelText = node => {
    if (node?.nodeType === Node.TEXT_NODE) return node.data;
    if (!(node instanceof HTMLElement)
      || node.matches('input, select, textarea, output, button, script, style, [contenteditable], [role="option"], [role="listbox"]')
      || !visible(node)) return '';
    return Array.from(node.childNodes, labelText).join('');
  };
  const labelOf = node => {
    const root = node.getRootNode();
    const ids = node.getAttribute('aria-labelledby')?.trim();
    if (ids) {
      return ids.split(/\s+/).map(id => {
        const ref = typeof root.getElementById === 'function' ? root.getElementById(id) : document.getElementById(id);
        return labelText(ref);
      }).join(' ');
    }
    if (node.hasAttribute('aria-label')) return node.getAttribute('aria-label') || '';
    const labels = node.labels;
    if (labels) {
      if (labels.length !== 1 || labels[0].querySelectorAll(nativeControls).length > 1) return '';
      return labelText(labels[0]);
    }
    if (node.id && typeof root.querySelectorAll === 'function') {
      const linked = Array.from(root.querySelectorAll('label[for]')).filter(l => l.htmlFor === node.id);
      if (linked.length === 1 && linked[0].querySelectorAll(allControls).length <= 1) return labelText(linked[0]);
    }
    return '';
  };
  const nameOf = node => labelOf(node).replace(/\s+/g, ' ').trim();
  const rawLabel = nameOf(el);
  if (isSensitiveNode(el, rawLabel)) return null;
  const nestedComboboxInput = roleOf(el) === 'combobox' && !(el instanceof HTMLInputElement)
    ? el.querySelector('input:not([type="hidden"])')
    : null;
  if (nestedComboboxInput && isSensitiveNode(nestedComboboxInput, nameOf(nestedComboboxInput))) return null;

  let label = null;
  if (reveal) {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    if (rawLabel && rawLabel.length <= 80 && !/[‪-‮⁦-⁩]/.test(rawLabel)) {
      let unique = true;
      const root = el.getRootNode();
      if (typeof root.querySelectorAll === 'function') {
        for (const other of root.querySelectorAll(allControls)) {
          if (other !== el && visible(other) && nameOf(other) === rawLabel) {
            unique = false;
            break;
          }
        }
      }
      if (unique) label = rawLabel;
    }
    let outside = rect.top < 0 || rect.left < 0 || rect.bottom > innerHeight || rect.right > innerWidth;
    for (let parent = el.parentElement; parent && !outside; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const box = parent.getBoundingClientRect();
      outside = (style.overflowY !== 'visible' && (rect.top < box.top || rect.bottom > box.bottom))
        || (style.overflowX !== 'visible' && (rect.left < box.left || rect.right > box.right));
    }
    if (outside) el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
  }

  const normText = str => (str || '').replace(/\s+/g, ' ').trim();
  const displayTextOf = node => {
    const walk = cur => {
      if (!cur) return '';
      if (cur.nodeType === Node.TEXT_NODE) return cur.data || '';
      if (!(cur instanceof Element)) return '';
      if (cur.matches('script, style, [role="listbox"], [role="option"]')) return '';
      return Array.from(cur.childNodes, walk).join('');
    };
    return normText(walk(node));
  };
  const selectedOptionsOf = container => Array.from(
    container.querySelectorAll('[role="option"][aria-selected="true"]'),
    o => [o.id || '', o.getAttribute('data-value') || '', normText(o.textContent)],
  );
  const controlledSelectedOf = node => {
    const ids = [node.getAttribute('aria-controls') || '', node.getAttribute('aria-owns') || '']
      .join(' ').trim().split(/\s+/).filter(Boolean);
    if (!ids.length) return [];
    const root = node.getRootNode();
    const seen = new Set();
    const out = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const ref = (typeof root.getElementById === 'function' ? root.getElementById(id) : null)
        ?? document.getElementById(id);
      if (ref && (ref.matches('[role="listbox"]') || ref.querySelector('[role="option"]'))) {
        out.push(selectedOptionsOf(ref));
      }
    }
    return out;
  };

  let state;
  let popup = null;
  const role = roleOf(el);
  if (el instanceof HTMLSelectElement) {
    state = [el.selectedIndex, Array.from(el.selectedOptions, o => [o.index, o.value, o.text])];
  } else if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox' || el.type === 'radio') state = [el.checked, el.indeterminate];
    else if (role === 'combobox') {
      state = el.value;
      const controlled = controlledSelectedOf(el);
      if (controlled.length) popup = JSON.stringify(controlled);
    }
    else state = el.value;
  } else if (el instanceof HTMLTextAreaElement) {
    state = el.value;
  } else if (role === 'switch' || role === 'checkbox' || role === 'radio' || role === 'menuitemcheckbox' || role === 'menuitemradio') {
    state = (el.getAttribute('aria-checked') || 'false').trim().toLowerCase();
  } else if (role === 'radiogroup') {
    state = [
      Array.from(el.querySelectorAll('[role="radio"][aria-checked="true"]'), r => [r.id || '', r.getAttribute('data-value') || '', normText(r.textContent)]),
      Array.from(el.querySelectorAll('input[type="radio"]:checked'), r => [r.id || '', r.value]),
    ];
  } else if (role === 'slider' || role === 'spinbutton') {
    state = [el.getAttribute('aria-valuenow') ?? '', el.getAttribute('aria-valuetext') ?? ''];
  } else if (role === 'listbox') {
    state = selectedOptionsOf(el);
  } else if (role === 'combobox') {
    const controlled = controlledSelectedOf(el);
    const nestedListboxes = Array.from(el.querySelectorAll('[role="listbox"]'), selectedOptionsOf);
    state = [
      nestedComboboxInput ? nestedComboboxInput.value : null,
      displayTextOf(el),
      el.getAttribute('aria-valuetext') ?? '',
      el.getAttribute('data-value') ?? '',
    ];
    if (controlled.length || nestedListboxes.length) popup = JSON.stringify([controlled, nestedListboxes]);
  } else if (role === 'textbox' || role === 'searchbox' || isContentEditableRoot(el)) {
    state = el.textContent ?? '';
  } else {
    state = (el.getAttribute('aria-pressed') || '').trim().toLowerCase();
  }
  return { label, kind, state: JSON.stringify([kind, state]), popup };
}`;
