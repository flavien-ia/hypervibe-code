// A clock that needs no account key (the shape of a forge's schedule): it works with no account,
// so it never goes with a site, and never answers for "no account".
export const meta = { capability: "clock", provider: "free-clock", displayName: "Free Clock", secret: null };

export function configure() {}
