/** Half-open interval [validFrom, validTo); a null `validTo` means "still true". */
export function isValidAt(validFrom: Date, validTo: Date | null, asOf: Date): boolean {
  return (
    validFrom.getTime() <= asOf.getTime() &&
    (validTo === null || validTo.getTime() > asOf.getTime())
  );
}

/** True when two half-open intervals share any instant. */
export function intervalsOverlap(
  aFrom: Date,
  aTo: Date | null,
  bFrom: Date,
  bTo: Date | null,
): boolean {
  const aEnd = aTo === null ? Number.POSITIVE_INFINITY : aTo.getTime();
  const bEnd = bTo === null ? Number.POSITIVE_INFINITY : bTo.getTime();
  return aFrom.getTime() < bEnd && bFrom.getTime() < aEnd;
}
