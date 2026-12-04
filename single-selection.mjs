export const singleTankIds = Object.freeze([0, 1, 2, 3, 4]);
export const allSingleMapIds = Object.freeze([0, 1, 2, 3, 4]);
export const challengeMapIds = Object.freeze(allSingleMapIds.filter(id => id !== 3));

export function singleMapIds(mode) {
  return mode === 'challenge' ? challengeMapIds : allSingleMapIds;
}

export function resolveSingleChoice(value, allowed, randomPool, random = Math.random) {
  if (value === 'random') return randomPool[Math.floor(random() * randomPool.length)];
  if (value === null || value === '') return undefined;
  const id = Number(value);
  return allowed.includes(id) ? id : undefined;
}
