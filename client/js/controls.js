const held = new Set();
const KEYS = {
  ArrowUp: 'gas', KeyW: 'gas', ArrowDown: 'brake', KeyS: 'brake',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right'
};

export function initControls(isRacing, onCamera, onReset, onItem) {
  addEventListener('keydown', e => {
    if (!isRacing()) return;
    if (KEYS[e.code]) { held.add(KEYS[e.code]); e.preventDefault(); }
    if (e.code === 'Space' && !e.repeat) { e.preventDefault(); onItem?.(); }
    if (e.code === 'KeyC' && !e.repeat) onCamera();
    if (e.code === 'KeyR' && !e.repeat && onReset) onReset();
  });
  addEventListener('keyup', e => held.delete(KEYS[e.code]));
  addEventListener('blur', () => held.clear());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) held.clear();
  });
  for (const button of document.querySelectorAll('#touch button')) {
    const key = button.dataset.key;
    if (!key) continue;
    button.addEventListener('pointerdown', e => {
      e.preventDefault();
      try { button.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      if (key === 'item') onItem?.();
      else held.add(key);
    });
    if (key !== 'item') {
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        button.addEventListener(type, () => held.delete(key));
      }
    }
    button.addEventListener('contextmenu', e => e.preventDefault());
  }
}

export const readInput = () => ({
  t: (held.has('gas') ? 1 : 0) - (held.has('brake') ? 1 : 0),
  s: (held.has('left') ? 1 : 0) - (held.has('right') ? 1 : 0)
});
export const clearInput = () => held.clear();
