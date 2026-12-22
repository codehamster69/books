import { codeStateMap } from 'regional/in';

/** Indian states and union territories, as the payroll rules name them. */
export function getStateOptions(): { value: string; label: string }[] {
  return [...new Set(Object.values(codeStateMap))]
    .filter((state) => !state.startsWith('Other '))
    .sort()
    .map((state) => ({ value: state, label: state }));
}
