// 격리된 문맥에서 같은 DOM 노드를 인계 직전과 반환 직후에 읽는다. 이름이나 CSS 선택자로 다시 찾지 않는다.
export const HANDOFF_FIELD_FUNCTION = String.raw`function(reveal) {
  const el = this;
  const controls = 'input, select, textarea';
  const visible = node => node.isConnected && !node.closest('[hidden], [aria-hidden="true"]')
    && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    && node.getClientRects().length > 0;
  if (el.ownerDocument !== document || !el.matches(controls) || !visible(el)
      || el.matches(':disabled, [readonly], [aria-readonly="true"]') || el.closest('[inert], [aria-disabled="true"]')
      || /^(hidden|button|submit|reset|image|file|password)$/.test(el.type)
      || /^(circle|disc|square)$/.test(getComputedStyle(el).webkitTextSecurity)) return null;

  // 라벨 안에 든 선택지, 현재 입력값, 보이지 않는 설명은 요청에 붙이지 않는다.
  const labelText = node => {
    if (node?.nodeType === Node.TEXT_NODE) return node.data;
    if (!(node instanceof HTMLElement) || node.matches('input, select, textarea, output, button, script, style, [contenteditable], [role="option"]')
        || !visible(node)) return '';
    return Array.from(node.childNodes, labelText).join('');
  };
  const labelOf = node => {
    const ids = node.getAttribute('aria-labelledby')?.trim();
    if (ids) return ids.split(/\s+/).map(id => labelText(node.getRootNode().getElementById(id))).join(' ');
    if (node.hasAttribute('aria-label')) return node.getAttribute('aria-label');
    const labels = node.labels;
    if (labels?.length !== 1 || labels[0].querySelectorAll(controls).length > 1) return '';
    return labelText(labels[0]);
  };
  const nameOf = node => labelOf(node).replace(/\s+/g, ' ').trim();
  const label = nameOf(el);
  if (!label || label.length > 80 || /[‪-‮⁦-⁩]/.test(label)) return null;
  const clues = [el.id, el.name, el.autocomplete, el.placeholder, label].join(' ');
  if (/password|passwd|passcode|secret|token|api[ _-]?key|pin\b|otp|one-time|verification|cc-|card|cvv|cvc|webauthn|비밀|암호|인증|보안|카드|주민|계좌|토큰/i.test(clues)) return null;
  for (const other of el.getRootNode().querySelectorAll(controls)) {
    if (other !== el && visible(other) && nameOf(other) === label) return null;
  }

  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  if (reveal) {
    let outside = rect.top < 0 || rect.left < 0 || rect.bottom > innerHeight || rect.right > innerWidth;
    for (let parent = el.parentElement; parent && !outside; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const box = parent.getBoundingClientRect();
      outside = (style.overflowY !== 'visible' && (rect.top < box.top || rect.bottom > box.bottom))
        || (style.overflowX !== 'visible' && (rect.left < box.left || rect.right > box.right));
    }
    if (outside) el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
  }
  const state = el instanceof HTMLSelectElement ? Array.from(el.selectedOptions, option => option.value)
    : el.type === 'checkbox' || el.type === 'radio' ? [el.checked, el.indeterminate] : el.value;
  return { label, state: JSON.stringify([el.type, state]) };
}`;
