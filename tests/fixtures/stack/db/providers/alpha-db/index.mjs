// A database module that works with the account of the host "alpha", for the recette of
// scripts/stack/companions.mjs. With the preset of `multi`, that account has two ways to keep a
// database: the case where nothing is taken without being named.
export const meta = { capability: "db", provider: "alpha-db", displayName: "Alpha DB", secret: { item: "ALPHA", field: "token" } };
