// The one place these tests compile a pattern from a string.
//
// Every pattern the tests build comes from this repository, never from a user:
// plugin.json's detection and resume patterns, the Daintree reader rule the
// tests port, and phrases from the checked-in fixtures (escaped first). The
// tests and this helper are not part of the plugin package. A pattern longer
// than MAX_PATTERN_LENGTH, or one that is not a string, fails the test instead
// of being compiled.
export const MAX_PATTERN_LENGTH = 512;

export function trustedPattern(source, flags = "") {
  if (typeof source !== "string") throw new TypeError("a pattern must be a string");
  if (source.length > MAX_PATTERN_LENGTH) {
    throw new RangeError(`a pattern is longer than ${MAX_PATTERN_LENGTH} characters: ${source.slice(0, 40)}…`);
  }
  return new RegExp(source, flags);
}
