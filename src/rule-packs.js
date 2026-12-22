export const rulePacks = Object.freeze({
  default: Object.freeze(['required-sections', 'approval-explicitness']),
  sections: Object.freeze(['required-sections']),
  approvals: Object.freeze(['approval-explicitness']),
});

export function resolveRules(selection = 'default') {
  const names = typeof selection === 'string' ? [selection] : selection;
  if (!Array.isArray(names) || names.length === 0) {
    throw new TypeError('rules must be a pack name or a non-empty array of rule names');
  }
  const enabled = new Set();
  for (const name of names) {
    const expanded = rulePacks[name] ?? (['required-sections', 'approval-explicitness'].includes(name) ? [name] : null);
    if (!expanded) throw new TypeError(`Unknown rule pack or rule: ${name}`);
    for (const rule of expanded) enabled.add(rule);
  }
  return enabled;
}
