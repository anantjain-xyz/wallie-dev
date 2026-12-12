/**
 * Attributes that ask password managers (1Password, LastPass, Bitwarden, and
 * Dashlane via `data-form-type`) not to offer autofill on a field. Spread them
 * on non-secret text inputs, such as names, addresses, and identifiers, together
 * with `autoComplete="off"`. Leave credential inputs alone: people may want
 * their password manager there.
 */
export const ignorePasswordManagers = {
  "data-1p-ignore": "",
  "data-bwignore": "",
  "data-form-type": "other",
  "data-lpignore": "true",
} as const;
