// Case-insensitive matching of names against patterns, where * stands for any
// text and ? for one character.

const withoutDesktopSuffix = name => name.replace(/\.desktop$/, '');

export const normalizeName = name => withoutDesktopSuffix((name ?? '').trim().toLowerCase());

// "*.desktop" stays as it is: without the suffix it would match everything.
const normalizeNamePattern = pattern => {
  const name = normalizeName(pattern);
  return /^[*?]*$/.test(name) ? pattern : name;
};

const toRegExp = pattern => {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.');
  return new RegExp(`^${source}$`, 'is');
};

// Returns a function that tells whether any of the given strings matches.
export const createMatcher = patterns => {
  const regexes = patterns.map(pattern => pattern.trim()).filter(Boolean).map(toRegExp);
  return candidates => regexes.some(regex => candidates.some(candidate => regex.test(candidate)));
};

// Like createMatcher(), for window and app names passed through normalizeName().
export const createNameMatcher = patterns => createMatcher(patterns.map(normalizeNamePattern));
