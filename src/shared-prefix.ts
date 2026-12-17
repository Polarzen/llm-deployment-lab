export const sharedPrefixRule = "shared-prefix-v1" as const;
const max = BigInt(Number.MAX_SAFE_INTEGER);

/** O(1) stable-state geometry. No real tokens, cache entries or runtime are accessed. */
export function prefixReservation(c: number, p: number, s: number, block: 1 | 16) {
  if (
    !Number.isSafeInteger(c) ||
    c < 1 ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > 65536 ||
    !Number.isSafeInteger(s) ||
    s < 0 ||
    s > c
  )
    throw new RangeError("sharedPrefixTokens must be a safe integer between 0 and context");
  const [C, P, S, B] = [c, p, s, block].map(BigInt);
  const perSequence = ((C + B - 1n) / B) * B;
  const logical = P * C;
  const independent = P * perSequence;
  const eligible = (S / B) * B;
  const padding = P * (perSequence - C);
  const saved = (P - 1n) * eligible;
  const physical = independent - saved;
  const exact = (n: bigint) => {
    if (n > max) throw new RangeError("Unrepresentable token reservation");
    return Number(n);
  };
  return {
    perSequence: exact(perSequence),
    logical: exact(logical),
    physical: exact(physical),
    padding: exact(padding),
    independent,
    eligible: exact(eligible),
    unsharedPrefixTail: exact(S - eligible),
    privateSuffixPerSequence: exact(C - S),
    paddingPerSequence: exact(perSequence - C),
    privateSlotsPerSequence: exact(perSequence - eligible),
    saved,
  };
}

export function prefixEvidence(
  reservation: ReturnType<typeof prefixReservation>,
  declared: number,
  blockSize: number,
  bytesPerSlot: number,
  weightBytes: number,
) {
  const safe = (v: bigint) => (v <= max ? Number(v) : null);
  const K = BigInt(bytesPerSlot);
  const independentBytes = reservation.independent * K;
  return {
    rule: sharedPrefixRule,
    declared,
    blockSize,
    eligible: reservation.eligible,
    unsharedPrefixTail: reservation.unsharedPrefixTail,
    privateSuffixPerSequence: reservation.privateSuffixPerSequence,
    paddingPerSequence: reservation.paddingPerSequence,
    privateSlotsPerSequence: reservation.privateSlotsPerSequence,
    independentSlots: safe(reservation.independent),
    savedSlots: safe(reservation.saved),
    physicalSlots: reservation.physical,
    paddingSlots: reservation.padding,
    independentKvBytes: safe(independentBytes),
    independentRequiredBytes: safe(independentBytes + BigInt(weightBytes)),
    savedKvBytes: safe(reservation.saved * K),
  };
}
