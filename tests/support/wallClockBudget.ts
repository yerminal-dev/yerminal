// Budgets for measured wall-clock time. The local budgets were set on development machines; GitHub's runners are
// several times slower, so when CI is set every budget is four times as large.
const CI_BUDGET_FACTOR = 4;

/** The budget in milliseconds for this machine: the given value locally, four times it on CI. */
export function wallClockBudget(milliseconds: number): number {
  return process.env.CI ? milliseconds * CI_BUDGET_FACTOR : milliseconds;
}
