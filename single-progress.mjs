const challengeProgressKey = 'scentress.challenge.cleared.v1';

export function browserProgressStorage() {
  try { return window.localStorage; } catch { return null; }
}

export function clearedStage(storage) {
  try {
    const saved = Number(storage.getItem(challengeProgressKey));
    return Number.isInteger(saved) && saved >= 0 && saved <= 10 ? saved : 0;
  } catch {
    return 0;
  }
}

export function saveChallengeWin(storage, stage) {
  const cleared = clearedStage(storage);
  if (!Number.isInteger(stage) || stage < 1 || stage > 10 || stage !== cleared + 1) return cleared;
  try {
    storage.setItem(challengeProgressKey, String(stage));
    return stage;
  } catch {
    return cleared;
  }
}

