const held = new Set();
const KEYS = {
  ArrowUp: 'gas', KeyW: 'gas', ArrowDown: 'brake', KeyS: 'brake',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right'
};
const REAR_KEYS = new Set(['KeyB', 'ShiftLeft', 'ShiftRight']);

export function initControls(isRacing, onCamera, onReset, onItem) {
  addEventListener('keydown', e => {
    if (!isRacing()) return;
    if (KEYS[e.code]) { held.add(KEYS[e.code]); e.preventDefault(); }
    if (REAR_KEYS.has(e.code)) { held.add('rear'); }
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      onItem?.(held.has('rear'));
    }
    if (e.code === 'KeyC' && !e.repeat) onCamera();
    if (e.code === 'KeyR' && !e.repeat && onReset) onReset();
  });
  addEventListener('keyup', e => {
    held.delete(KEYS[e.code]);
    if (REAR_KEYS.has(e.code)) held.delete('rear');
  });
  addEventListener('blur', () => held.clear());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) held.clear();
  });
  for (const button of document.querySelectorAll('#touch button')) {
    const key = button.dataset.key;
    if (!key) continue;
    let startY = 0;
    button.addEventListener('pointerdown', e => {
      e.preventDefault();
      startY = e.clientY;
      try { button.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      if (key === 'rearItem') {
        onItem?.(true);
      } else if (key !== 'item') {
        held.add(key);
      }
    });
    if (key === 'item') {
      const fire = e => {
        const swipeDown = (e.clientY - startY) > 22;
        onItem?.(swipeDown || held.has('rear'));
      };
      button.addEventListener('pointerup', fire);
    } else if (key !== 'rearItem') {
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        button.addEventListener(type, () => held.delete(key));
      }
    }
    button.addEventListener('contextmenu', e => e.preventDefault());
  }
}

export const isRearHeld = () => held.has('rear');
export const readInput = () => ({
  t: (held.has('gas') ? 1 : 0) - (held.has('brake') ? 1 : 0),
  s: (held.has('left') ? 1 : 0) - (held.has('right') ? 1 : 0)
});
export const clearInput = () => held.clear();
