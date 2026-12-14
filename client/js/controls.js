const held = new Set();
const KEYS = {
  ArrowUp: 'gas', KeyW: 'gas', ArrowDown: 'brake', KeyS: 'brake', Space: 'brake',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right'
};

export function initControls(isRacing, onCamera) {
  addEventListener('keydown', e => {
    if (!isRacing()) return;
    if (KEYS[e.code]) { held.add(KEYS[e.code]); e.preventDefault(); }
    if (e.code === 'KeyC' && !e.repeat) onCamera();
  });
  addEventListener('keyup', e => held.delete(KEYS[e.code]));
  addEventListener('blur', () => held.clear());
  for (const button of document.querySelectorAll('#touch button')) {
    const key = button.dataset.key;
    button.addEventListener('pointerdown', e => { e.preventDefault(); button.setPointerCapture(e.pointerId); held.add(key); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
      button.addEventListener(type, () => held.delete(key));
    button.addEventListener('contextmenu', e => e.preventDefault());
  }
}

export const readInput = () => ({
  t: (held.has('gas') ? 1 : 0) - (held.has('brake') ? 1 : 0),
  s: (held.has('left') ? 1 : 0) - (held.has('right') ? 1 : 0)
});
export const clearInput = () => held.clear();
