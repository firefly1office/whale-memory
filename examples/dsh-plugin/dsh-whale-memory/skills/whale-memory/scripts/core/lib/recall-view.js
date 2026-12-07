export function readOnlyOptions(opts) {
  if (opts.includeSealed) throw new Error('includeSealed is unavailable for this read-only view')
  return { ...opts, mark: false, includeSealed: false }
}
