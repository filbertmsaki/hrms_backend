/** The intersection can only be inferred when the attendance totals imply the same bound. */
export function nightOvertimeMinutes(
  worked: number,
  night: number,
  overtime: number,
  approved?: number | null,
) {
  const min = Math.max(0, night + overtime - worked);
  const max = Math.min(night, overtime);
  if (approved != null)
    return Number.isInteger(approved) && approved >= min && approved <= max
      ? approved
      : null;
  return min === max ? min : null;
}
