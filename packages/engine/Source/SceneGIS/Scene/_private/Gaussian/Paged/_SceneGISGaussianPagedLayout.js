const shWords = [0, 4, 9, 16];

/** The correction word is followed by 3, 8 or 15 directional RGB words. @private */
export function pagedShWords(degree) {
  return shWords[degree ?? 0];
}

/** @private */
export default { pagedShWords };
