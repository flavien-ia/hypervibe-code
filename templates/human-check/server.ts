// The contact form's anti-robot check, on the server: none on this project's stack.
// Written by the Hypervibe harness (its contact page); the contact router calls verifyHuman().
//
// The stack this project was made with offers no check from a provider it already uses: adding one
// would add a subprocessor the stack was chosen to avoid. The form keeps its hidden field, and the
// contact route its limit per address on the server. Same exports as the check of a stack that has
// one, so the router stays the same.

export type HumanCheck = {
  ok: boolean;
  why: "passed" | "refused" | "no-secret" | "unverified" | "none";
};

export function verifyHuman(token: string | undefined, ip?: string): Promise<HumanCheck> {
  void token;
  void ip;
  return Promise.resolve({ ok: true, why: "none" });
}
