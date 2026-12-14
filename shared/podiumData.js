// Pure helper that derives podium ceremony data from the server's final race results.

export function ordinal(n) {
  if (!Number.isFinite(n) || n <= 0) return '-';
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

export function buildPodiumData(results, myId = null) {
  if (!Array.isArray(results) || !results.length) {
    return { top3: [], winnerName: 'Race Over', myPosition: null, myLabel: 'DNF', myFinished: false, prizeOrder: [3, 2, 1] };
  }
  const top3 = results.slice(0, 3).map((r, i) => ({
    place: i + 1,
    id: r.id,
    name: r.name || `Racer ${i + 1}`,
    car: r.car || 'sleigh',
    color: r.color || '#d7263d',
    totalMs: r.totalMs ?? null,
    bestLapMs: r.bestLapMs ?? null
  }));
  const winner = top3[0];
  const me = myId ? results.find(r => r.id === myId) : null;
  const myFinished = Boolean(me && me.totalMs !== null && me.totalMs !== undefined);
  const myPosition = me ? me.position : null;
  const myLabel = !me ? '' : myFinished ? `Your position: ${ordinal(myPosition)} 🎁` : 'Your position: DNF';

  return {
    top3,
    winnerName: winner?.totalMs !== null ? winner.name : 'No Finishers',
    myPosition,
    myLabel,
    myFinished,
    prizeOrder: top3.map(t => t.place).reverse() // [3, 2, 1]
  };
}
