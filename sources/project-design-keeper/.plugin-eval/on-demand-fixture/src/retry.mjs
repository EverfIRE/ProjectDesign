export function shouldRetry(attempt, maximum) {
  return Number.isInteger(attempt) && Number.isInteger(maximum) && attempt >= 1 && attempt < maximum;
}
