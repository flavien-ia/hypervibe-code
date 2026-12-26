# How a version is released

What happens between "the source changed" and "a machine installs the new
version", in the order it happens. The pipeline runs on the maintainer's
machine (it holds paths and a publication token); its steps are not private,
and this page exists so that what SECURITY.md says about releases can be read
against something. When a step changes, this page changes in the same commit.

## The steps

1. **The checks gate the release.** The release goes through the export of the
   Harness Creator, the tool the plugin is maintained with, and through the
   plugin's publication sheet, which lists its own steps. The Creator's
   controls run first (structure, hygiene, access), then the plugin's own
   check. A failure stops the release before any version is written.
2. **The version is written in one place**: `.claude-plugin/plugin.json`. No
   other file of the source carries the number. The archive alone also gets it
   in the plugin's entry of `marketplace.json`, derived from `plugin.json` when
   the archive is built, because the versions of the plugin ported to other
   assistants read it there.
3. **The changelog entry is written for the people who install the plugin**,
   in French, from what was noted under "À venir" as the changes were made. It
   goes at the top of `CHANGELOG.md`, which travels in the archive.
4. **An archive is built** from the files of the source that git tracks, under
   a single folder named after the plugin (`hypervibe-code/`), without what
   belongs to the maintainer alone (the publication sheet, what
   `.harnessignore` names). It is kept, with its SHA-256 fingerprint, in a
   private archive folder where every version stays. The archive is then
   signed there, with the release key (`ssh-keygen -Y sign -n file`), and the
   signature is checked with the key the installed copies carry
   (`scripts/allowed_signers`).
5. **Nothing of the maintainer's private life goes public.** The archive is
   unpacked and searched for it before the public repository is touched; a
   finding stops the release.
6. **The recipes run on the archive itself**, unpacked, not on the working
   copy: the tests under `tests/` that are not already green on exactly these
   bytes. A red one stops the release.
7. **The public repository is a mirror.** Its content is replaced by the
   archive's, byte for byte (a file the archive no longer carries disappears),
   keeping only its own `.gitignore`. A change merged on GitHub and not
   carried back into the source is overwritten by the next release: send
   patches or issues rather than pull requests, or expect the maintainer to
   port a merged one by hand.
8. **Commit and tag are signed** with the release key published in
   SECURITY.md (an SSH signature, git 2.34 and later). Without the key the
   release stops rather than shipping an unsigned tag among signed ones. The
   signatures of the commit and of the tag are verified locally, with
   `git verify-commit` and `git verify-tag`, **before** the push: a signature
   that does not verify is never pushed.
9. **Push**, typed by hand and confirmed, then the tag's presence on the
   remote is checked.
10. **The signed archive goes to the platform, then the version is published.**
    The archive of step 4 and its signature are handed over first; without a
    signature that verifies, nothing is sent. The platform then reads the tag
    from GitHub (files, bilingual documentation, the list of commands), and
    serves that very archive, byte for byte: it rebuilds nothing, since a
    rebuilt archive would not carry the signature and no installed copy would
    take it. It refuses the version when the archive or its signature is
    missing, and marks it current otherwise. The changelog shown on the platform is the version's entry in the
    archive's `CHANGELOG.md`. Subscribers are never notified by the pipeline.
11. **The fingerprint goes to GitHub**, and GitHub is asked about the
    signature. The SHA-256 the platform computed is read back from
    `/api/plugin/current` and written in the release notes with the tagged
    commit; then the GitHub API is asked whether it holds the tag's signature
    valid (`verification.verified` with `reason: valid`). Anything else is
    reported in the release summary.
12. **What is served is checked against what was built.** The archive the
    platform serves is downloaded and must be the archive built in step 4,
    byte for byte; the signature it announces must verify, and its fingerprint
    be the one in the release notes. The update command of the archive itself
    is then played in a throwaway folder, as an installed copy would run it.
    Last, the files of the tag on GitHub must be those of the archive (the
    repository's own tests and `.gitignore` set apart): the source anyone can
    read is the source of what is served.

The Enterprise harnesses (two proprietary variants that share most of this
code) are kept in the same source: the files they share with this plugin are
checked identical, byte for byte, so that a fix made here is not silently
missing there.

## What this does and does not prove

- A signed tag proves the **source tree** came from the maintainer. Anyone can
  check it without trusting GitHub's badge: the key and the command are in
  SECURITY.md.
- The archive a machine installs is **rebuilt by the platform** from that tag.
  Its fingerprint is what `/update-hypervibe-code` verifies, against the site that
  serves it, and what the release notes repeat. The tag does not sign that
  fingerprint: making it do so needs a reproducible build, which is future
  work, and this page will say so when it lands.
- The recipes run on the maintainer's machine, on the candidate archive,
  before the tag exists. They are not re-run on the served archive: step 12
  compares it, byte for byte, with the archive they ran on.

## Checking a release yourself

```bash
# The tag is the maintainer's (key in SECURITY.md)
git -c gpg.ssh.allowedSignersFile=allowed_signers verify-tag v<version>

# The archive you downloaded is the one the release notes describe
sha256sum hypervibe-code-v<version>.zip
```

The release notes of every tag since v3.0.2 carry the SHA-256 of the served
archive and the SHA of the tagged commit. Tags up to v3.0.1 predate the key
and are not signed.
